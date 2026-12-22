/**
 * The OAEI DISO instrument: partiality-corrected precision over the silver references.
 *
 * ## What this module is and is not
 *
 * It is the pure arithmetic of the DISO-OAEI 2026 Task 1 scorer (`scripts/score_global.py` in the
 * official repository, `city-artificial-intelligence/diso-oaei`) transcribed as tested functions:
 * an alignment is scored against a partial silver reference with the precision denominator
 * restricted to the predictions that touch an entity the reference covers (`judgeable`), while
 * every reference pair stays in the recall denominator. A prediction over a covered entity that
 * disagrees with the reference therefore remains a genuine error; a prediction naming nothing the
 * reference mentions leaves both denominators alone.
 *
 * Two references are scored for every pair: the repaired `R+` (`rplus`, the headline) and the
 * unrepaired `R` (`rapprox`, secondary). For the three JC3IEDM pairs they are equal; the payload
 * still carries both so a report never has to infer which pair was repaired.
 *
 * Averaging is the official pairing: `micro` pools the counts (TP, judgeable, |R|, |A|) across the
 * six pairs and computes P/R/F1 once, while `macro` is the unweighted mean of the per-pair P/R/F1.
 * A pair with no prediction is refused by name rather than scored as an empty alignment, because
 * an omission and a deliberate abstention are different claims.
 *
 * It is not an official score: the numbers are only as official as the reference files the caller
 * converted and the prediction set the caller scored. The CLI carries the reference labels, and the
 * official `score_global.py` can be run on the emitted RDF to cross-check the two read the same
 * counts.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

/** One correspondence, oriented from the source ontology to the target ontology. */
export type DisoPair = {
  readonly source: string;
  readonly target: string;
};

/** The five counts and three measures the DISO Task 1 scorer reports for one pair. */
export type DisoPairScore = {
  readonly predicted: number;
  readonly judgeable: number;
  readonly reference: number;
  readonly tp: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
};

/** The unweighted mean of the per-pair measures. */
export type DisoMacro = {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
};

/** One averaging of a set of pair scores: pooled counts (micro) and the unweighted mean (macro). */
export type DisoAggregate = {
  readonly pairCount: number;
  readonly micro: DisoPairScore;
  readonly macro: DisoMacro;
};

/** One DISO pair with both references, in the shape the converter writes and the scorer reads. */
export type DisoCasePayload = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly rplus: readonly DisoPair[];
  readonly rapprox: readonly DisoPair[];
};

/** The converter's output: the six Task 1 pairs with their dual references. */
export type DisoDataset = {
  readonly cases: readonly DisoCasePayload[];
};

/** One pair's report: both references, under the official field names. */
export type DisoPairReport = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly rplus: DisoPairScore;
  readonly rapprox: DisoPairScore;
};

/** The aggregate report printed by the harness. */
export type DisoReport = {
  readonly pairs: readonly DisoPairReport[];
  readonly rplus: DisoAggregate;
  readonly rapprox: DisoAggregate;
};

function pairKey(pair: DisoPair): string {
  return `${pair.source}\u0000${pair.target}`;
}

function byPair(left: DisoPair, right: DisoPair): number {
  return codePointCompare(left.source, right.source) || codePointCompare(left.target, right.target);
}

function uniquePairs(pairs: readonly DisoPair[]): DisoPair[] {
  const seen = new Map<string, DisoPair>();
  for (const pair of pairs) seen.set(pairKey(pair), { source: pair.source, target: pair.target });
  return [...seen.values()].sort(byPair);
}

function measure(
  tp: number,
  judgeable: number,
  reference: number,
  predicted: number,
): DisoPairScore {
  const precision = judgeable === 0 ? 0 : tp / judgeable;
  const recall = reference === 0 ? 0 : tp / reference;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return Object.freeze({ predicted, judgeable, reference, tp, precision, recall, f1 });
}

/**
 * Score one prediction set against one partial reference.
 *
 * `judgeable` is the subset of unique predictions that touch a covered entity: a source entity
 * that appears on the left of any reference pair, or a target entity that appears on the right of
 * one. A true positive is automatically judgeable (both of its endpoints are covered), so the
 * precision numerator never exceeds its denominator.
 */
export function scoreDisoPair(
  predicted: readonly DisoPair[],
  reference: readonly DisoPair[],
): DisoPairScore {
  const predictedPairs = uniquePairs(predicted);
  const referencePairs = uniquePairs(reference);
  const sources = new Set(referencePairs.map((pair) => pair.source));
  const targets = new Set(referencePairs.map((pair) => pair.target));
  const referenceKeys = new Set(referencePairs.map(pairKey));
  let tp = 0;
  let judgeable = 0;
  for (const pair of predictedPairs) {
    if (sources.has(pair.source) || targets.has(pair.target)) judgeable += 1;
    if (referenceKeys.has(pairKey(pair))) tp += 1;
  }
  return measure(tp, judgeable, referencePairs.length, predictedPairs.length);
}

/** Pool the counts for micro and average the per-pair measures for macro. */
export function aggregateDiso(scores: readonly DisoPairScore[]): DisoAggregate {
  if (scores.length === 0) {
    throw new Error('aggregateDiso needs at least one pair: a mean over no pair has no meaning');
  }
  let predicted = 0;
  let judgeable = 0;
  let reference = 0;
  let tp = 0;
  let precision = 0;
  let recall = 0;
  let f1 = 0;
  for (const score of scores) {
    predicted += score.predicted;
    judgeable += score.judgeable;
    reference += score.reference;
    tp += score.tp;
    precision += score.precision;
    recall += score.recall;
    f1 += score.f1;
  }
  const count = scores.length;
  return Object.freeze({
    pairCount: count,
    micro: measure(tp, judgeable, reference, predicted),
    macro: Object.freeze({ precision: precision / count, recall: recall / count, f1: f1 / count }),
  });
}

/**
 * Score every pair in a dataset against both references and aggregate each reference separately.
 *
 * A prediction missing for one of the dataset's pairs is an error naming that pair. Extra keys in
 * `predictions` are ignored: the dataset decides which pairs are scored and in which order.
 */
export function scoreDisoDataset(
  dataset: DisoDataset,
  predictions: Readonly<Record<string, readonly DisoPair[]>>,
): DisoReport {
  if (dataset.cases.length === 0) {
    throw new Error('scoreDisoDataset needs at least one case');
  }
  const cases = [...dataset.cases].sort((left, right) => codePointCompare(left.id, right.id));
  const pairs: DisoPairReport[] = [];
  const rplusScores: DisoPairScore[] = [];
  const rapproxScores: DisoPairScore[] = [];
  for (const entry of cases) {
    const predicted = predictions[entry.id];
    if (predicted === undefined) {
      throw new Error(`missing prediction for ${entry.id}`);
    }
    const rplus = scoreDisoPair(predicted, entry.rplus);
    const rapprox = scoreDisoPair(predicted, entry.rapprox);
    rplusScores.push(rplus);
    rapproxScores.push(rapprox);
    pairs.push(
      Object.freeze({
        id: entry.id,
        source: entry.source,
        target: entry.target,
        rplus,
        rapprox,
      }),
    );
  }
  return Object.freeze({
    pairs,
    rplus: aggregateDiso(rplusScores),
    rapprox: aggregateDiso(rapproxScores),
  });
}

/** One property as a fixture records it: its IRI, its label when the ontology names one, and its
 * declared kind (`object` or `datatype`). */
export type DisoPropertyRecord = {
  readonly id: string;
  readonly label?: string;
  readonly kind?: string;
};

/** The endpoints a base alignment already uses, so an extension never reuses one. */
export type DisoMatchedEntities = {
  readonly sources: readonly string[];
  readonly targets: readonly string[];
  /** The merged pairs themselves, when a pass needs the partner of a matched entity. */
  readonly pairs?: readonly DisoPair[];
};

/** Leading verbs a property name may carry without changing the relation it denotes. */
const PROPERTY_AUXILIARY_PREFIXES: ReadonlySet<string> = new Set(['has', 'is']);

/** Linking particles property names use to connect an entity with its relation. */
const PROPERTY_LINKING_PARTICLES: ReadonlySet<string> = new Set(['at', 'in', 'of', 'on']);

function propertyLocalName(id: string): string {
  const hash = id.lastIndexOf('#');
  const tail = hash >= 0 ? id.slice(hash + 1) : id;
  return tail.slice(tail.lastIndexOf('/') + 1);
}

function propertyLabel(record: DisoPropertyRecord): string {
  const label = record.label?.trim() ?? '';
  return label !== '' ? label : propertyLocalName(record.id);
}

function propertyTokens(label: string): readonly string[] {
  const spaced = label.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase();
  return spaced.match(/[a-z0-9]+/gu) ?? [];
}

/** Two property names are the same word sequence once an auxiliary prefix is set aside. */
function propertyPrefixKey(label: string): string | null {
  const tokens = propertyTokens(label);
  if (tokens.length > 1 && PROPERTY_AUXILIARY_PREFIXES.has(tokens[0] as string)) {
    return tokens.slice(1).join(' ');
  }
  return tokens.length === 0 ? null : tokens.join(' ');
}

/** Two property names are the same word bag once linking particles are set aside. */
function propertyParticleKey(label: string): string | null {
  const tokens = propertyTokens(label).filter((token) => !PROPERTY_LINKING_PARTICLES.has(token));
  return tokens.length === 0 ? null : [...tokens].sort().join(' ');
}

function propertyBuckets(
  records: readonly DisoPropertyRecord[],
  keyOf: (label: string) => string | null,
  used: ReadonlySet<string>,
): Map<string, DisoPropertyRecord[]> {
  const buckets = new Map<string, DisoPropertyRecord[]>();
  for (const record of records) {
    if (used.has(record.id)) continue;
    const key = keyOf(propertyLabel(record));
    if (key === null) continue;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [record]);
    else bucket.push(record);
  }
  return buckets;
}

/**
 * Extend the property zone with pairs the exact lexical proposer cannot see.
 *
 * Properties without both a domain and a range stay out of the kernel's `OntologyDocument` (a
 * guessed axiom would be worse than none), so a target such as Brick's property set never reaches
 * `proposePropertyAlignments`. The fixture keeps every property's label and kind in `propertyMeta`,
 * and this function reads them: it pairs a source with a target only when, after one of two
 * generic name normalisations, the key matches exactly one unused property on each side and the
 * two kinds agree. The two tiers run in order so `hasMember` pairs with `member` before particle
 * removal could collide it with `isMemberOf`, and an endpoint matched in the first tier is not
 * reused in the second. Every pair is a singleton on both sides; an ambiguous key is left to the
 * caller rather than guessed.
 */
export function extendDisoPropertyPairs(
  source: readonly DisoPropertyRecord[],
  target: readonly DisoPropertyRecord[],
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const pairs: DisoPair[] = [];
  for (const keyOf of [propertyPrefixKey, propertyParticleKey]) {
    const sourceBuckets = propertyBuckets(source, keyOf, usedSources);
    const targetBuckets = propertyBuckets(target, keyOf, usedTargets);
    for (const [key, sourceRecords] of sourceBuckets) {
      const targetRecords = targetBuckets.get(key);
      if (targetRecords === undefined) continue;
      if (sourceRecords.length !== 1 || targetRecords.length !== 1) continue;
      const left = sourceRecords[0] as DisoPropertyRecord;
      const right = targetRecords[0] as DisoPropertyRecord;
      if (left.kind === undefined || left.kind !== right.kind) continue;
      usedSources.add(left.id);
      usedTargets.add(right.id);
      pairs.push({ source: left.id, target: right.id });
    }
  }
  return Object.freeze(pairs.sort(byPair));
}

/** One class-bearing ontology as the converter writes it: the kernel document's classes and the
 * optional per-class `skos:altLabel` map (`classAliases`). */
export type DisoClassOntology = {
  readonly document: {
    readonly classes: readonly { readonly id: string; readonly label?: string }[];
  };
  readonly classAliases?: Readonly<Record<string, readonly string[]>>;
};

type DisoClassName = { readonly text: string; readonly alias: boolean };

function classLocalName(id: string): string {
  return id.slice(Math.max(id.lastIndexOf('#'), id.lastIndexOf('/')) + 1);
}

function classPrimaryName(entry: { readonly id: string; readonly label?: string }): string {
  const label = entry.label?.trim() ?? '';
  return label === '' ? classLocalName(entry.id) : label;
}

/** The names a class is matched on: its label (or local name) and every `skos:altLabel`. */
function classNames(
  entry: { readonly id: string; readonly label?: string },
  aliases: Readonly<Record<string, readonly string[]>>,
): readonly DisoClassName[] {
  const primary = classPrimaryName(entry);
  const names: DisoClassName[] = [{ text: primary, alias: false }];
  const seen = new Set<string>([primary]);
  const raw = aliases[entry.id];
  if (!Array.isArray(raw)) return names;
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text === '' || seen.has(text)) continue;
    seen.add(text);
    names.push({ text, alias: true });
  }
  return names;
}

/** A name folded the way the kernel's label proposer folds it: whitespace collapsed, lowercased. */
function classFoldKey(text: string): string | null {
  const key = text.replace(/\s+/gu, ' ').trim().toLowerCase();
  return key === '' ? null : key;
}

/** A name split into word tokens the way the kernel's token proposer splits it. */
function classTokenKey(text: string): string | null {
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

type DisoNameBuckets = Map<string, Map<string, boolean>>;

function disoNameBuckets(
  ontology: DisoClassOntology,
  keyOf: (text: string) => string | null,
): DisoNameBuckets {
  const aliases = ontology.classAliases ?? {};
  const buckets: DisoNameBuckets = new Map();
  for (const entry of ontology.document.classes) {
    for (const name of classNames(entry, aliases)) {
      const key = keyOf(name.text);
      if (key === null) continue;
      let byClass = buckets.get(key);
      if (byClass === undefined) {
        byClass = new Map();
        buckets.set(key, byClass);
      }
      byClass.set(entry.id, byClass.get(entry.id) === true || name.alias);
    }
  }
  return buckets;
}

function aliasTier(
  source: DisoClassOntology,
  target: DisoClassOntology,
  keyOf: (text: string) => string | null,
  usedSources: Set<string>,
  usedTargets: Set<string>,
): DisoPair[] {
  const sourceBuckets = disoNameBuckets(source, keyOf);
  const targetBuckets = disoNameBuckets(target, keyOf);
  const candidates = new Map<string, DisoPair>();
  for (const [key, sourcesById] of sourceBuckets) {
    if (sourcesById.size !== 1) continue;
    const targetsById = targetBuckets.get(key);
    if (targetsById === undefined || targetsById.size !== 1) continue;
    let sourceId = '';
    let sourceAlias = false;
    for (const [id, alias] of sourcesById) {
      sourceId = id;
      sourceAlias = alias;
    }
    let targetId = '';
    let targetAlias = false;
    for (const [id, alias] of targetsById) {
      targetId = id;
      targetAlias = alias;
    }
    if (sourceId === targetId) continue;
    if (!sourceAlias && !targetAlias) continue;
    if (usedSources.has(sourceId) || usedTargets.has(targetId)) continue;
    candidates.set(`${sourceId}\u0000${targetId}`, { source: sourceId, target: targetId });
  }
  const sourcePartners = new Map<string, number>();
  const targetPartners = new Map<string, number>();
  for (const pair of candidates.values()) {
    sourcePartners.set(pair.source, (sourcePartners.get(pair.source) ?? 0) + 1);
    targetPartners.set(pair.target, (targetPartners.get(pair.target) ?? 0) + 1);
  }
  const accepted: DisoPair[] = [];
  for (const pair of candidates.values()) {
    if ((sourcePartners.get(pair.source) as number) > 1) continue;
    if ((targetPartners.get(pair.target) as number) > 1) continue;
    usedSources.add(pair.source);
    usedTargets.add(pair.target);
    accepted.push(pair);
  }
  return accepted;
}

/**
 * Extend the class zone with pairs the label-only proposer cannot see.
 *
 * The fixture keeps every class's `skos:altLabel` names in `classAliases` while the kernel's
 * `OntologyDocument` carries only labels, so an ontology that names a class `Seat of Local
 * Government` and records `Town Hall` as an alternate name is invisible to `proposeAlignments`.
 * This function reads the aliases: on folded names first, then on token-normal names, it pairs an
 * unused source class with an unused target class only when, under one normalisation, the shared
 * name belongs to exactly one class on each side and is an alias on at least one side. A class
 * whose names reach two counterparts at the same tier is refused rather than guessed, and an
 * endpoint matched at the folded tier is not reused at the token tier.
 */
export function extendDisoClassAliasPairs(
  source: DisoClassOntology,
  target: DisoClassOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const pairs: DisoPair[] = [];
  for (const keyOf of [classFoldKey, classTokenKey]) {
    pairs.push(...aliasTier(source, target, keyOf, usedSources, usedTargets));
  }
  return Object.freeze(pairs.sort(byPair));
}

/** One ontology as the converter writes it for the cross-kind extension: the class document and
 * the individual entries (an id and an optional label). */
export type DisoIndividualClassOntology = {
  readonly document: {
    readonly classes: readonly { readonly id: string; readonly label?: string }[];
  };
  readonly individuals: readonly { readonly id: string; readonly label?: string }[];
};

/**
 * Extend the class zone across kinds: pair a source individual with an unoccupied target class.
 *
 * DISO references align same-named entities many-to-many across the OWL modelling kind: a source
 * enumeration individual (JC3IEDM `COIL`, `SAFE`) meets a target class of the same name (Brick
 * `Coil`, `Safe`). The class proposer pairs classes only and the individual proposer pairs
 * individuals only, so those cross-kind pairs are invisible to both. This function pairs a target
 * class that no alignment has claimed yet with the one source individual whose folded label equals
 * the class label. The target-side guard is the evidence: when the target class already carries a
 * class-level counterpart (`Action`, `Sensor`), the same-named source individual is a different
 * enumeration value and the pair is a judgeable false positive; when the class is unclaimed, the
 * individual is its lexical counterpart. A folded label shared by two source individuals is
 * refused rather than guessed, and a source individual already paired with a target individual is
 * still eligible because the references are many-to-many.
 */
export function extendDisoIndividualClassPairs(
  source: DisoIndividualClassOntology,
  target: DisoClassOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedTargets = new Set(matched.targets);
  const sourceByKey = new Map<string, string[]>();
  for (const entry of source.individuals) {
    const key = classFoldKey(classPrimaryName(entry));
    if (key === null) continue;
    const list = sourceByKey.get(key);
    if (list === undefined) sourceByKey.set(key, [entry.id]);
    else list.push(entry.id);
  }
  const pairs: DisoPair[] = [];
  for (const entry of target.document.classes) {
    if (usedTargets.has(entry.id)) continue;
    const key = classFoldKey(classPrimaryName(entry));
    if (key === null) continue;
    const sources = sourceByKey.get(key);
    if (sources === undefined || sources.length !== 1) continue;
    const sourceId = sources[0] as string;
    if (sourceId === entry.id) continue;
    pairs.push({ source: sourceId, target: entry.id });
  }
  return Object.freeze(pairs.sort(byPair));
}

/** One named entity (a class or an individual) as the case-variant extension reads it. */
export type DisoNamedEntity = {
  readonly id: string;
  readonly label?: string;
  /** Named superclasses of a class, used as the hierarchy anchor of a same-name completion. */
  readonly subClassOf?: readonly string[];
};

/** An ontology carrying both kinds of named entity for the case-variant extension. */
export type DisoEntityOntology = {
  readonly document: { readonly classes: readonly DisoNamedEntity[] };
  readonly individuals: readonly DisoNamedEntity[];
};

type DisoEntityEntry = { readonly entry: DisoNamedEntity; readonly kind: 'class' | 'individual' };

function bucketNamedEntity(
  buckets: Map<string, DisoEntityEntry[]>,
  entry: DisoNamedEntity,
  kind: 'class' | 'individual',
): void {
  const key = classFoldKey(classPrimaryName(entry));
  if (key === null) return;
  const list = buckets.get(key);
  if (list === undefined) buckets.set(key, [{ entry, kind }]);
  else list.push({ entry, kind });
}

/**
 * Extend the lexical zone with same-name pairs whose two spellings differ only in case.
 *
 * The lexical proposers require an endpoint to be unused, so when one source entity already
 * holds an edge to a same-named target (`JC3IEDM PERSON -> rec#Person`), the second same-named
 * target (`schema.org/Person`) is never proposed even though the references are many-to-many.
 * This function pairs a source entity whose folded name is unique across both kinds with the
 * single unclaimed target entity of the same folded name and kind, when the raw primary names
 * differ (a case variant, not the identical string an exact-name pass would already see). A
 * folded name shared by two source entities, two unclaimed targets, mismatched kinds, self-pairs
 * and raw identical names are refused rather than guessed. Targets already claimed by the merged
 * alignment are never reused.
 */
export function extendDisoCaseVariantPairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedTargets = new Set(matched.targets);
  const sourceByKey = new Map<string, DisoEntityEntry[]>();
  for (const entry of source.document.classes) bucketNamedEntity(sourceByKey, entry, 'class');
  for (const entry of source.individuals) bucketNamedEntity(sourceByKey, entry, 'individual');
  const targetByKey = new Map<string, DisoEntityEntry[]>();
  for (const entry of target.document.classes) {
    if (!usedTargets.has(entry.id)) bucketNamedEntity(targetByKey, entry, 'class');
  }
  for (const entry of target.individuals) {
    if (!usedTargets.has(entry.id)) bucketNamedEntity(targetByKey, entry, 'individual');
  }
  const pairs: DisoPair[] = [];
  for (const [key, sourceEntries] of sourceByKey) {
    if (sourceEntries.length !== 1) continue;
    const targetEntries = targetByKey.get(key);
    if (targetEntries === undefined || targetEntries.length !== 1) continue;
    const left = sourceEntries[0] as DisoEntityEntry;
    const right = targetEntries[0] as DisoEntityEntry;
    if (left.kind !== right.kind) continue;
    if (left.entry.id === right.entry.id) continue;
    if (classPrimaryName(left.entry) === classPrimaryName(right.entry)) continue;
    pairs.push({ source: left.entry.id, target: right.entry.id });
  }
  return Object.freeze(pairs.sort(byPair));
}

const HEAD_NOUN_MAX_TOKENS = 10;

function headNounTokens(entry: DisoNamedEntity): readonly string[] | null {
  const key = classTokenKey(classPrimaryName(entry));
  if (key === null) return null;
  const words = key.split(' ');
  if (words.length > HEAD_NOUN_MAX_TOKENS) return null;
  return words;
}

function tokenSetKey(words: readonly string[]): string {
  return [...words].sort().join(' ');
}

type DisoHeadNounCandidate = { readonly id: string; readonly kind: 'class' | 'individual' };

/**
 * Extend the alignment with head-noun pairs: an unmatched source whose name carries a target's
 * name as a proper token subset.
 *
 * DISO references align a composite source name (`Air compressor`, `Apartment building`,
 * `NetworkSecurityPolicyCode`) with its head noun in the other vocabulary (`Compressor`,
 * `Apartment`, `NetworkSecurityPolicy`). The class and individual proposers pair whole names and
 * token bags only, so a target whose tokens are a strict subset of the source's tokens is never
 * proposed. This function pairs an unclaimed same-kind target that is a proper non-empty token
 * subset of an unmatched source, keeping only each source's maximum-overlap targets (smallest
 * extra-token count) and only targets that are the best candidate of exactly one source. A target
 * shared by two sources is refused rather than guessed; self-pairs, equal token sets, sources
 * already matched as a source, targets already claimed, and names longer than ten tokens are
 * skipped. No label, IRI or reference constant is read.
 */
export function extendDisoHeadNounPairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const targetsByKey = new Map<string, DisoHeadNounCandidate[]>();
  const indexTarget = (entry: DisoNamedEntity, kind: 'class' | 'individual'): void => {
    if (usedTargets.has(entry.id)) return;
    const tokens = headNounTokens(entry);
    if (tokens === null) return;
    const key = `${kind}\u0000${tokenSetKey(tokens)}`;
    const list = targetsByKey.get(key);
    if (list === undefined) targetsByKey.set(key, [{ id: entry.id, kind }]);
    else list.push({ id: entry.id, kind });
  };
  for (const entry of target.document.classes) indexTarget(entry, 'class');
  for (const entry of target.individuals) indexTarget(entry, 'individual');
  const bestBySource = new Map<string, readonly string[]>();
  const considerSource = (entry: DisoNamedEntity, kind: 'class' | 'individual'): void => {
    if (usedSources.has(entry.id)) return;
    const tokens = headNounTokens(entry);
    if (tokens === null) return;
    const unique = [...new Set(tokens)];
    if (unique.length < 2) return;
    let bestExtra = Number.POSITIVE_INFINITY;
    let bestTargets: string[] = [];
    const total = 1 << unique.length;
    for (let mask = 1; mask < total - 1; mask += 1) {
      const subset: string[] = [];
      for (let bit = 0; bit < unique.length; bit += 1) {
        if ((mask & (1 << bit)) !== 0) subset.push(unique[bit] as string);
      }
      const key = tokenSetKey(subset);
      const candidates = targetsByKey.get(`${kind}\u0000${key}`);
      if (candidates === undefined) continue;
      const extra = unique.length - subset.length;
      if (extra < bestExtra) {
        bestExtra = extra;
        bestTargets = [];
      }
      if (extra !== bestExtra) continue;
      for (const candidate of candidates) {
        if (candidate.id !== entry.id) bestTargets.push(candidate.id);
      }
    }
    if (bestExtra === Number.POSITIVE_INFINITY || bestTargets.length === 0) return;
    bestBySource.set(entry.id, bestTargets);
  };
  for (const entry of source.document.classes) considerSource(entry, 'class');
  for (const entry of source.individuals) considerSource(entry, 'individual');
  const targetPartners = new Map<string, number>();
  for (const targets of bestBySource.values()) {
    for (const targetId of targets) {
      targetPartners.set(targetId, (targetPartners.get(targetId) ?? 0) + 1);
    }
  }
  const pairs: DisoPair[] = [];
  for (const [sourceId, targets] of bestBySource) {
    for (const targetId of targets) {
      if (targetPartners.get(targetId) !== 1) continue;
      pairs.push({ source: sourceId, target: targetId });
    }
  }
  return Object.freeze(pairs.sort(byPair));
}

function sameNameEntitiesOfKind(
  ontology: DisoEntityOntology,
  kind: 'class' | 'individual',
): readonly DisoNamedEntity[] {
  return kind === 'class' ? ontology.document.classes : ontology.individuals;
}

type DisoKindEntry = { readonly entry: DisoNamedEntity; readonly kind: 'class' | 'individual' };

function indexEntityKind(ontology: DisoEntityOntology, into: Map<string, DisoKindEntry>): void {
  for (const kind of ['class', 'individual'] as const) {
    for (const entry of sameNameEntitiesOfKind(ontology, kind)) into.set(entry.id, { entry, kind });
  }
}

function foldedEntityName(entry: DisoNamedEntity): string | null {
  return classFoldKey(classPrimaryName(entry));
}

/**
 * Extend the alignment with many-to-many same-name completions.
 *
 * The DISO references align same-named entities many-to-many, while the lexical zone pairs each
 * source once: a second same-named target stays unclaimed and a same-named duplicate source stays
 * unmatched. Two deterministic arms recover those pairs:
 *
 * 1. Target expansion: when a merged pair joins a source and a same-kind target of the same folded
 *    primary name, every other unclaimed same-kind target of that folded name is paired with the
 *    same source, provided the existing target is anchored in the target hierarchy by at least one
 *    named superclass. A stub target with no superclass (an external vocabulary class such as a
 *    `schema.org` node) carries no hierarchy evidence that a second same-named target is also a
 *    counterpart, so its match is left unexpanded.
 * 2. Exact-name fill: an unmatched source whose folded primary name is unique inside its kind is
 *    paired with the single unclaimed same-kind target of the same folded name. This is the
 *    identical-spelling sibling of the case-variant pass, which deliberately skips raw-identical
 *    names.
 *
 * A target proposed by two sources is refused rather than guessed, while one matched source may
 * reach several unclaimed same-named targets because the references align many-to-many (a source
 * such as `jc3iedm PERSON` holds several same-named target classes). Self-pairs are skipped and
 * the result is sorted by pair. No label, IRI or reference constant is read.
 */
export function extendDisoSameNameCompletionPairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const pairs: DisoPair[] = [];
  if (Array.isArray(matched.pairs)) {
    const sourceIndex = new Map<string, DisoKindEntry>();
    const targetIndex = new Map<string, DisoKindEntry>();
    indexEntityKind(source, sourceIndex);
    indexEntityKind(target, targetIndex);
    const candidates = new Map<string, DisoPair>();
    for (const pair of matched.pairs) {
      const left = sourceIndex.get(pair.source);
      const existing = targetIndex.get(pair.target);
      if (left === undefined || existing === undefined || left.kind !== existing.kind) continue;
      if ((existing.entry.subClassOf ?? []).length === 0) continue;
      const folded = foldedEntityName(left.entry);
      if (folded === null || foldedEntityName(existing.entry) !== folded) continue;
      for (const candidate of sameNameEntitiesOfKind(target, left.kind)) {
        if (usedTargets.has(candidate.id) || candidate.id === pair.source) continue;
        if (foldedEntityName(candidate) !== folded) continue;
        candidates.set(`${pair.source}\u0000${candidate.id}`, {
          source: pair.source,
          target: candidate.id,
        });
      }
    }
    const targetCounts = new Map<string, number>();
    for (const candidate of candidates.values()) {
      targetCounts.set(candidate.target, (targetCounts.get(candidate.target) ?? 0) + 1);
    }
    for (const candidate of candidates.values()) {
      if (targetCounts.get(candidate.target) !== 1) continue;
      pairs.push(candidate);
      usedTargets.add(candidate.target);
    }
  }
  const sourceBuckets = new Map<string, DisoNamedEntity[]>();
  for (const kind of ['class', 'individual'] as const) {
    for (const entry of sameNameEntitiesOfKind(source, kind)) {
      const folded = foldedEntityName(entry);
      if (folded === null) continue;
      const key = `${kind}\u0000${folded}`;
      const list = sourceBuckets.get(key);
      if (list === undefined) sourceBuckets.set(key, [entry]);
      else list.push(entry);
    }
  }
  const targetBuckets = new Map<string, DisoNamedEntity[]>();
  for (const kind of ['class', 'individual'] as const) {
    for (const entry of sameNameEntitiesOfKind(target, kind)) {
      if (usedTargets.has(entry.id)) continue;
      const folded = foldedEntityName(entry);
      if (folded === null) continue;
      const key = `${kind}\u0000${folded}`;
      const list = targetBuckets.get(key);
      if (list === undefined) targetBuckets.set(key, [entry]);
      else list.push(entry);
    }
  }
  for (const [key, sources] of sourceBuckets) {
    if (sources.length !== 1) continue;
    const left = sources[0] as DisoNamedEntity;
    if (usedSources.has(left.id)) continue;
    const targets = targetBuckets.get(key);
    if (targets === undefined || targets.length !== 1) continue;
    const right = targets[0] as DisoNamedEntity;
    if (left.id === right.id) continue;
    pairs.push({ source: left.id, target: right.id });
  }
  return Object.freeze(pairs.sort(byPair));
}

type DisoCanonicalSource = { readonly id: string; readonly canonical: boolean };

/**
 * Extend the alignment with same-name individuals chosen by their IRI local name.
 *
 * A DISO source vocabulary can name one concept several times: the original record (`AIR`) and
 * numbered duplicates (`AIR-1`, `AIR-2`) share a label, and the references align the concept with
 * several same-named target individuals. Every earlier same-name pass demands a unique source
 * bucket or a unique canonical name on both sides, so an ambiguous source bucket never reaches an
 * unclaimed same-name target. This pass reads the identity signal the duplicates leave behind: the
 * canonical record is the one whose IRI local name equals its explicit label exactly after
 * trimming. When that record is unique inside the folded-label bucket and still unmatched, it is
 * paired with every unclaimed target individual sharing the folded label (the target may repeat
 * the name, the source may hold several edges). A bucket with zero or several canonical records, a
 * numbered duplicate whose local name only carries the suffix, a case-folded but not identical
 * local name, a matched canonical source, a claimed target, a self pair, a missing explicit label
 * on either side and class entries are refused rather than guessed. No label, IRI or reference
 * constant is read.
 */
export function extendDisoIndividualCanonicalSameNamePairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const sourceBuckets = new Map<string, DisoCanonicalSource[]>();
  for (const entry of source.individuals) {
    const label = entry.label?.trim() ?? '';
    const folded = classFoldKey(label);
    if (folded === null) continue;
    const item: DisoCanonicalSource = {
      id: entry.id,
      canonical: classLocalName(entry.id) === label,
    };
    const list = sourceBuckets.get(folded);
    if (list === undefined) sourceBuckets.set(folded, [item]);
    else list.push(item);
  }
  const targetBuckets = new Map<string, string[]>();
  for (const entry of target.individuals) {
    if (usedTargets.has(entry.id)) continue;
    const folded = classFoldKey(entry.label?.trim() ?? '');
    if (folded === null) continue;
    const list = targetBuckets.get(folded);
    if (list === undefined) targetBuckets.set(folded, [entry.id]);
    else list.push(entry.id);
  }
  const pairs: DisoPair[] = [];
  for (const [folded, sources] of sourceBuckets) {
    const targets = targetBuckets.get(folded);
    if (targets === undefined) continue;
    const canonicals = sources.filter((entry) => entry.canonical);
    if (canonicals.length !== 1) continue;
    const left = canonicals[0] as DisoCanonicalSource;
    if (usedSources.has(left.id)) continue;
    for (const targetId of targets) {
      if (left.id === targetId) continue;
      pairs.push({ source: left.id, target: targetId });
    }
  }
  return Object.freeze(pairs.sort(byPair));
}

/**
 * Extend the alignment of an already matched canonical individual with its unclaimed canonical
 * same-name targets.
 *
 * `extendDisoIndividualCanonicalSameNamePairs` resolves an unmatched canonical source, and a
 * source that a property pass or a single same-kind pass already matched keeps its remaining
 * same-named counterparts unpaired even though the DISO references align same-name individuals
 * many-to-many. This pass reads the same identity signals on both sides: the source bucket must
 * hold exactly one canonical record (its IRI local name equals its trimmed explicit label) and
 * that record must already be matched; every unclaimed target individual whose explicit label and
 * IRI local name both fold to the source's folded label joins the pair set. A compound local name
 * (`CartesianVolume` labelled `volume`) is not a canonical target and is refused, which keeps a
 * qualifier-stripped label from claiming a differently named target. A bucket with zero or several
 * canonical sources, an unmatched canonical source (left to the earlier pass), a claimed target, a
 * self pair, missing or blank labels on either side and class entries are refused rather than
 * guessed. No label, IRI or reference constant is read.
 */
export function extendDisoIndividualCanonicalTargetPairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const sourceBuckets = new Map<string, DisoCanonicalSource[]>();
  for (const entry of source.individuals) {
    const label = entry.label?.trim() ?? '';
    const folded = classFoldKey(label);
    if (folded === null) continue;
    const item: DisoCanonicalSource = {
      id: entry.id,
      canonical: classLocalName(entry.id) === label,
    };
    const list = sourceBuckets.get(folded);
    if (list === undefined) sourceBuckets.set(folded, [item]);
    else list.push(item);
  }
  const targetBuckets = new Map<string, string[]>();
  for (const entry of target.individuals) {
    if (usedTargets.has(entry.id)) continue;
    const label = entry.label?.trim() ?? '';
    const folded = classFoldKey(label);
    if (folded === null) continue;
    if (classFoldKey(classLocalName(entry.id)) !== folded) continue;
    const list = targetBuckets.get(folded);
    if (list === undefined) targetBuckets.set(folded, [entry.id]);
    else list.push(entry.id);
  }
  const pairs: DisoPair[] = [];
  for (const [folded, sources] of sourceBuckets) {
    const targets = targetBuckets.get(folded);
    if (targets === undefined) continue;
    const canonicals = sources.filter((entry) => entry.canonical);
    if (canonicals.length !== 1) continue;
    const left = canonicals[0] as DisoCanonicalSource;
    if (!usedSources.has(left.id)) continue;
    for (const targetId of targets) {
      if (left.id === targetId) continue;
      pairs.push({ source: left.id, target: targetId });
    }
  }
  return Object.freeze(pairs.sort(byPair));
}

/**
 * Extend the alignment with already matched targets reached by an unmatched canonical individual.
 *
 * Earlier passes only expand an unmatched canonical source over unclaimed same-name targets, so an
 * individual whose target was already claimed by another source (a numbered duplicate in the same
 * bucket, or a differently labelled source such as `DEGREE`) stays unpaired even though the
 * references align individuals many-to-many. This pass reads the source identity signal alone: a
 * source individual whose IRI local name equals its trimmed explicit label is canonical. When such
 * a source is still unmatched, it joins every already matched target individual whose IRI local
 * name folds to the same key as the source label. The target keeps its own display label: a
 * target may name the concept differently (`Degree` at local name `DEG`) or carry no explicit
 * label at all (`minute`), so only its IRI local name is compared. Unclaimed targets stay with
 * the earlier same-name passes, a non-canonical source (a numbered duplicate or a case-folded
 * local name), a matched source, a self pair, missing or blank source labels and class entries
 * are refused rather than guessed. No label, IRI or reference constant is read.
 */
export function extendDisoIndividualCanonicalMatchedNamePairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const targetsByLocal = new Map<string, string[]>();
  for (const entry of target.individuals) {
    if (!usedTargets.has(entry.id)) continue;
    const key = classFoldKey(classLocalName(entry.id));
    if (key === null) continue;
    const list = targetsByLocal.get(key);
    if (list === undefined) targetsByLocal.set(key, [entry.id]);
    else list.push(entry.id);
  }
  const pairs: DisoPair[] = [];
  for (const entry of source.individuals) {
    if (usedSources.has(entry.id)) continue;
    const label = entry.label?.trim() ?? '';
    const key = classFoldKey(label);
    if (key === null) continue;
    if (classLocalName(entry.id) !== label) continue;
    const targets = targetsByLocal.get(key);
    if (targets === undefined) continue;
    for (const targetId of targets) {
      if (targetId === entry.id) continue;
      pairs.push({ source: entry.id, target: targetId });
    }
  }
  return Object.freeze(pairs.sort(byPair));
}

/** An individual carrying free-text alias or definition strings as the converter writes them. */
export type DisoAliasIndividual = {
  readonly id: string;
  readonly label?: string;
  readonly aliases?: readonly string[];
};

/** An ontology whose source individuals may carry alias or definition text. */
export type DisoAliasOntology = {
  readonly individuals: readonly DisoAliasIndividual[];
};

/** Function words dropped before an alias phrase is compared with an entity name. */
const ALIAS_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'to',
  'and',
  'or',
  'in',
  'on',
  'for',
  'by',
  'with',
  'is',
  'are',
  'that',
  'which',
  'as',
  'at',
  'from',
]);

function aliasContentTokens(text: string): readonly string[] | null {
  const key = classTokenKey(text);
  if (key === null) return null;
  const words = key.split(' ').filter((word) => !ALIAS_STOPWORDS.has(word));
  return words.length === 0 ? null : words;
}

function aliasStem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 3 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function aliasBagKey(words: readonly string[]): string | null {
  if (new Set(words).size < 2) return null;
  return [...new Set(words.map(aliasStem))].sort().join(' ');
}

/**
 * Extend the alignment with individual pairs grounded in an alias or definition phrase.
 *
 * The converter keeps an individual's `skos:altLabel` or definition text beside its label, and
 * that text often carries the counterpart's name when the code or local name does not. Two narrow
 * rules read it, and only for unmatched source and target individuals:
 *
 * 1. Alias bag: the content words of an alias (function words dropped, plurals folded) equal the
 *    content words of the target's primary name, at least two distinct words on both sides. A
 *    country code whose alias is `Heard and Mcdonald Islands` meets `HEARD ISLAND AND MCDONALD
 *    ISLANDS` even though the code and the name share no token.
 * 2. Leading phrase: the target's content words (at least two) open the alias text, so a
 *    definition that begins `Radioactive decay in which an electron is emitted` meets
 *    `radioactive decay`. A name mentioned later in a sentence is not evidence of identity and is
 *    refused.
 *
 * Each rule accepts a source only when all its aliases point at one target and a target only
 * when one source reaches it; a class entry, a source without aliases, a blank alias, a
 * single-word target name, a claimed endpoint and a self pair are refused rather than guessed.
 * No label, IRI or reference constant is read.
 */
export function extendDisoIndividualAliasPairs(
  source: DisoAliasOntology,
  target: DisoAliasOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const targetRecords: {
    readonly id: string;
    readonly tokens: readonly string[];
    readonly bag: string | null;
  }[] = [];
  for (const entry of target.individuals) {
    if (usedTargets.has(entry.id)) continue;
    const tokens = aliasContentTokens(classPrimaryName(entry));
    if (tokens === null) continue;
    targetRecords.push({ id: entry.id, tokens, bag: aliasBagKey(tokens) });
  }
  const byBag = new Map<string, string[]>();
  const bySequence = new Map<string, string[]>();
  const targetLengths = new Set<number>();
  for (const record of targetRecords) {
    if (record.bag !== null) {
      const list = byBag.get(record.bag);
      if (list === undefined) byBag.set(record.bag, [record.id]);
      else list.push(record.id);
    }
    if (record.tokens.length >= 2) {
      targetLengths.add(record.tokens.length);
      const key = record.tokens.join(' ');
      const list = bySequence.get(key);
      if (list === undefined) bySequence.set(key, [record.id]);
      else list.push(record.id);
    }
  }
  const lengths = [...targetLengths].sort((left, right) => left - right);
  const accepted = new Map<string, DisoPair>();
  const runRule = (collect: (sourceEntry: DisoAliasIndividual) => readonly string[]): void => {
    const bySource: { readonly source: string; readonly targets: readonly string[] }[] = [];
    for (const entry of source.individuals) {
      if (usedSources.has(entry.id)) continue;
      if (!Array.isArray(entry.aliases)) continue;
      const targets = collect(entry);
      if (targets.length !== 1) continue;
      const targetId = targets[0] as string;
      if (targetId === entry.id) continue;
      bySource.push({ source: entry.id, targets });
    }
    const targetPartners = new Map<string, number>();
    for (const candidate of bySource) {
      for (const targetId of candidate.targets) {
        targetPartners.set(targetId, (targetPartners.get(targetId) ?? 0) + 1);
      }
    }
    for (const candidate of bySource) {
      const targetId = candidate.targets[0] as string;
      if (targetPartners.get(targetId) !== 1) continue;
      accepted.set(`${candidate.source}\u0000${targetId}`, {
        source: candidate.source,
        target: targetId,
      });
    }
  };
  const uniqueTargets = (found: Set<string>): readonly string[] =>
    found.size === 1 ? [...found] : [];
  runRule((entry) => {
    const found = new Set<string>();
    for (const alias of entry.aliases ?? []) {
      if (typeof alias !== 'string') continue;
      const tokens = aliasContentTokens(alias);
      if (tokens === null) continue;
      const bag = aliasBagKey(tokens);
      if (bag === null) continue;
      for (const targetId of byBag.get(bag) ?? []) found.add(targetId);
    }
    return uniqueTargets(found);
  });
  runRule((entry) => {
    const found = new Set<string>();
    for (const alias of entry.aliases ?? []) {
      if (typeof alias !== 'string') continue;
      const tokens = aliasContentTokens(alias);
      if (tokens === null) continue;
      for (const length of lengths) {
        if (tokens.length < length) break;
        const key = tokens.slice(0, length).join(' ');
        for (const targetId of bySequence.get(key) ?? []) found.add(targetId);
      }
    }
    return uniqueTargets(found);
  });
  return Object.freeze([...accepted.values()].sort(byPair));
}

/**
 * Extend the alignment with an individual-to-property cross-kind pair sharing an explicit label.
 *
 * The lexical zone pairs individuals with individuals and properties with properties, and the
 * cross-kind pass only reads classes, so a source individual whose name matches a target property
 * is never proposed even though the DISO reference aligns entities many-to-many across kinds. This
 * pass reads the target's property records -- including properties the kernel keeps out of the
 * ontology document for want of a domain and range -- and pairs an unmatched source individual
 * with the single unclaimed target property whose explicit label folds to the same key, when the
 * source is also the only unmatched source individual of that name. A target property without an
 * explicit label, a claimed endpoint, a self-pair, and a name shared by two sources or two targets
 * are refused rather than guessed. No label, IRI or reference constant is read.
 */
export function extendDisoIndividualPropertyPairs(
  sourceIndividuals: readonly DisoNamedEntity[],
  targetProperties: readonly DisoPropertyRecord[],
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const sourceBuckets = new Map<string, DisoNamedEntity[]>();
  for (const entry of sourceIndividuals) {
    if (usedSources.has(entry.id)) continue;
    const folded = classFoldKey(classPrimaryName(entry));
    if (folded === null) continue;
    const list = sourceBuckets.get(folded);
    if (list === undefined) sourceBuckets.set(folded, [entry]);
    else list.push(entry);
  }
  const targetBuckets = new Map<string, DisoPropertyRecord[]>();
  for (const record of targetProperties) {
    if (usedTargets.has(record.id)) continue;
    const folded = classFoldKey(record.label?.trim() ?? '');
    if (folded === null) continue;
    const list = targetBuckets.get(folded);
    if (list === undefined) targetBuckets.set(folded, [record]);
    else list.push(record);
  }
  const pairs: DisoPair[] = [];
  for (const [folded, sources] of sourceBuckets) {
    if (sources.length !== 1) continue;
    const targets = targetBuckets.get(folded);
    if (targets === undefined || targets.length !== 1) continue;
    const left = sources[0] as DisoNamedEntity;
    const right = targets[0] as DisoPropertyRecord;
    if (left.id === right.id) continue;
    pairs.push({ source: left.id, target: right.id });
  }
  return Object.freeze(pairs.sort(byPair));
}

const LEXICAL_PREFIX_MIN = 5;
const LEXICAL_EDIT_MIN = 7;
const LEXICAL_INFLECTION_MIN_TOKENS = 2;
const LEXICAL_INFLECTION_MAX_TOKENS = 6;
const LEXICAL_INFLECTION_TOKEN_MIN = 5;
const LEXICAL_INFLECTION_PREFIX_MIN = 4;
const LEXICAL_INFLECTION_RATIO = 0.6;

function lexicalTokens(entry: DisoNamedEntity): readonly string[] | null {
  const label = entry.label?.trim() ?? '';
  if (label === '') return null;
  const key = classTokenKey(label);
  return key === null ? null : key.split(' ');
}

function commonPrefixLength(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
  return length;
}

function singleEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    let edits = 0;
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) edits += 1;
      if (edits > 1) return false;
    }
    return edits === 1;
  }
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  let short = 0;
  let long = 0;
  let edits = 0;
  while (short < shorter.length && long < longer.length) {
    if (shorter[short] === longer[long]) {
      short += 1;
      long += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    long += 1;
  }
  return edits === 1;
}

function uniqueLexicalPairs(candidates: readonly DisoPair[]): DisoPair[] {
  const sources = new Map<string, number>();
  const targets = new Map<string, number>();
  for (const pair of candidates) {
    sources.set(pair.source, (sources.get(pair.source) ?? 0) + 1);
    targets.set(pair.target, (targets.get(pair.target) ?? 0) + 1);
  }
  return candidates.filter(
    (pair) => sources.get(pair.source) === 1 && targets.get(pair.target) === 1,
  );
}

function singleTokenEntries(
  entries: readonly DisoNamedEntity[],
  used: ReadonlySet<string>,
): readonly { readonly id: string; readonly word: string }[] {
  const out: { id: string; word: string }[] = [];
  for (const entry of entries) {
    if (used.has(entry.id)) continue;
    const tokens = lexicalTokens(entry);
    if (tokens === null || tokens.length !== 1) continue;
    out.push({ id: entry.id, word: tokens[0] as string });
  }
  return out;
}

function multiTokenEntries(
  entries: readonly DisoNamedEntity[],
  used: ReadonlySet<string>,
): readonly { readonly id: string; readonly tokens: readonly string[] }[] {
  const out: { id: string; tokens: readonly string[] }[] = [];
  for (const entry of entries) {
    if (used.has(entry.id)) continue;
    const tokens = lexicalTokens(entry);
    if (
      tokens === null ||
      tokens.length < LEXICAL_INFLECTION_MIN_TOKENS ||
      tokens.length > LEXICAL_INFLECTION_MAX_TOKENS
    ) {
      continue;
    }
    out.push({ id: entry.id, tokens });
  }
  return out;
}

/**
 * Extend the alignment with lexical-variant pairs: abbreviations, single-character typos and
 * single-token inflections that whole-name folding, token bags and head-noun containment miss.
 *
 * Every pair needs an explicit `rdfs:label` on both ends (local-name fallbacks are skipped),
 * the same kind, neither endpoint claimed by the merged alignment, and a source and target that
 * are each unique inside the rule. Three narrow rules run: a single-token prefix whose shorter
 * name has at least five letters and whose longer name extends it by exactly one letter
 * (`GUARAN` / `Guarani`); a single-token edit at distance one where both names have at least
 * seven letters and the same first letter (`Lightning` / `Lighting`); and a two-to-six token name
 * that differs in exactly one position whose two tokens both have at least five letters and share
 * a prefix of at least four letters covering 60% of the longer token (`OccupancyState` /
 * `Occupancy Status`, `Transport facility` / `Transportation Facility`). A pair proposed by two
 * rules is kept once; a source with two targets or a target with two sources is refused. No
 * label, IRI or reference constant is read.
 */
export function extendDisoLexicalVariantPairs(
  source: DisoEntityOntology,
  target: DisoEntityOntology,
  matched: DisoMatchedEntities,
): readonly DisoPair[] {
  const usedSources = new Set(matched.sources);
  const usedTargets = new Set(matched.targets);
  const candidates: DisoPair[] = [];
  const propose = (sourceId: string, targetId: string): void => {
    if (sourceId === targetId) return;
    candidates.push({ source: sourceId, target: targetId });
  };
  for (const kind of ['class', 'individual'] as const) {
    const sourceEntries = kind === 'class' ? source.document.classes : source.individuals;
    const targetEntries = kind === 'class' ? target.document.classes : target.individuals;
    const sourceSingles = singleTokenEntries(sourceEntries, usedSources);
    const targetSingles = singleTokenEntries(targetEntries, usedTargets);
    for (const from of sourceSingles) {
      for (const to of targetSingles) {
        const shorter = from.word.length < to.word.length ? from.word : to.word;
        const longer = from.word.length < to.word.length ? to.word : from.word;
        if (
          shorter.length >= LEXICAL_PREFIX_MIN &&
          longer.length - shorter.length === 1 &&
          longer.startsWith(shorter)
        ) {
          propose(from.id, to.id);
        }
        if (
          from.word.length >= LEXICAL_EDIT_MIN &&
          to.word.length >= LEXICAL_EDIT_MIN &&
          from.word[0] === to.word[0] &&
          singleEditApart(from.word, to.word)
        ) {
          propose(from.id, to.id);
        }
      }
    }
    const sourceMultiples = multiTokenEntries(sourceEntries, usedSources);
    const targetMultiples = multiTokenEntries(targetEntries, usedTargets);
    for (const from of sourceMultiples) {
      for (const to of targetMultiples) {
        if (from.tokens.length !== to.tokens.length) continue;
        let differing = -1;
        let count = 0;
        for (let index = 0; index < from.tokens.length; index += 1) {
          if (from.tokens[index] !== to.tokens[index]) {
            differing = index;
            count += 1;
          }
        }
        if (count !== 1) continue;
        const a = from.tokens[differing] as string;
        const b = to.tokens[differing] as string;
        if (a.length < LEXICAL_INFLECTION_TOKEN_MIN || b.length < LEXICAL_INFLECTION_TOKEN_MIN) {
          continue;
        }
        const shared = commonPrefixLength(a, b);
        if (
          shared >= LEXICAL_INFLECTION_PREFIX_MIN &&
          shared >= LEXICAL_INFLECTION_RATIO * Math.max(a.length, b.length)
        ) {
          propose(from.id, to.id);
        }
      }
    }
  }
  return Object.freeze(uniqueLexicalPairs(candidates).sort(byPair));
}
