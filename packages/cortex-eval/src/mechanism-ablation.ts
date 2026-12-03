/**
 * Offline mechanism instrument: quantify what each of the three replicated
 * retrieval/survival mechanisms would do to a fixed hit list and gold set,
 * without a model, an embedder, a clock or any I/O.
 *
 * This is a MEASURING INSTRUMENT, not a runtime answer path. Every signal is
 * injected by the caller (semantic / BM25 / entity scores, usage bits, gold unit
 * ids), so the only thing that differs between the baseline and treatment
 * readings is the ranking or retention rule under test. Nothing here changes a
 * shipped number, prompt or answer: a registered A/B dispatch still has to
 * attribute any accuracy delta before a mechanism is adopted. The point is to
 * get a zero-cost direction signal first, so a runner is only spent on a
 * mechanism that moves the instrument in the promised direction.
 *
 * The arithmetic is delegated to cortex-core's audited primitives — `scoreAndRank`
 * (mem0), `evidenceRetrievalReward` / `groupRelativeAdvantage` (HORMA) and
 * `compositeImportance` / `diversityFactor` / `survivalPotential` /
 * `strategicEvict` (SF-AMS). This module contributes only the adapter: how a
 * fixed, injected evaluation instance is projected into each primitive's input
 * and how its output is read back as a comparable recall/Jaccard number.
 */
import {
  scoreAndRank,
  evidenceRetrievalReward,
  groupRelativeAdvantage,
  compositeImportance,
  diversityFactor,
  survivalPotential,
  strategicEvict,
  type RetrievalReward,
  type ScoringCandidate,
} from '@agentix-e/cortex-core';

/** A hit as handed to the instrument: id plus the three injected ranking signals. */
export type MechanismHit = Readonly<{
  id: string;
  semantic: number;
  bm25: number;
  entity: number;
}>;

/** One memory considered by the SF-AMS retention instrument. */
export type RetentionCandidate = Readonly<{
  id: string;
  salience: number;
  entityWeight: number;
  /** Binary Gamma_usage signal. */
  usage: number;
}>;

/** mem0 instrument options, forwarded to `scoreAndRank`. */
export type Mem0InstrumentOptions = Readonly<{
  threshold?: number;
  topK?: number;
}>;

/** SF-AMS instrument options. */
export type SurvivalInstrumentOptions = Readonly<{
  lambda?: number;
  /** Similarity between each candidate and the query; 0 = novel by default. */
  similarities?: readonly number[];
}>;

/** The three mechanisms this instrument can compare. */
export type MechanismKind = 'mem0' | 'horma' | 'sfams';

/** A reading of one mechanism against a fixed baseline. */
export type MechanismReading = Readonly<{
  mechanism: MechanismKind;
  baselineRecall: number;
  treatmentRecall: number;
  delta: number;
}>;

/** mem0 reading: baseline is the retriever's own order; treatment is additive fusion. */
export type Mem0Reading = Readonly<{
  baselineIds: readonly string[];
  treatmentIds: readonly string[];
}>;

/** HORMA reading: baseline is the first candidate set; treatment scores every set. */
export type HormaReading = Readonly<{
  baseline: RetrievalReward;
  treatment: readonly RetrievalReward[];
  advantage: readonly number[];
}>;

/** SF-AMS reading: baseline is arrival-order eviction, treatment is potential-ranked. */
export type SfamsReading = Readonly<{
  baselineKeptIds: readonly string[];
  keptIds: readonly string[];
  goldRecall: number;
}>;

function recallOf(ids: readonly string[], gold: ReadonlySet<string>): number {
  if (gold.size === 0) return 1;
  // Recall is a set overlap, |ids ∩ gold| / |gold|. The instrument accepts
  // injected ids with no uniqueness guarantee, so de-duplicate before counting:
  // otherwise a repeated gold id could report a recall above 1 and hand a false
  // direction signal to the runner-decision gate.
  const found = new Set<string>();
  for (const id of ids) if (gold.has(id)) found.add(id);
  return found.size / gold.size;
}

/**
 * mem0 hybrid-scoring, read as an offline reordering of a fixed hit list.
 *
 * The BM25 map carries the injected raw scores; `scoreAndRank` normalises and
 * fuses them with semantic and entity signals under a pre-fusion semantic gate.
 * The carried `id` rides through each candidate's `payload` so the ranked result
 * can be projected back to the caller's id space without a name collision.
 */
export function mem0RetrievalReading(
  hits: readonly MechanismHit[],
  options: Mem0InstrumentOptions = {},
): Mem0Reading {
  const candidates: ScoringCandidate[] = hits.map((h) => ({
    id: h.id,
    // `scoreAndRank` reads the injected semantic signal from `score`; naming it
    // `semantic` here would make every candidate score 0 and the pre-gate drop them all.
    score: h.semantic,
    payload: h.id,
  }));
  const bm25 = new Map<string, number>();
  const entity = new Map<string, number>();
  for (const h of hits) {
    bm25.set(h.id, h.bm25);
    if (h.entity !== 0) entity.set(h.id, h.entity);
  }
  const ranked = scoreAndRank(candidates, bm25, entity, {
    ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
    ...(options.topK === undefined ? {} : { topK: options.topK }),
  });
  return {
    baselineIds: hits.map((h) => h.id),
    treatmentIds: ranked.map((r) => r.id),
  };
}

/**
 * HORMA evidence-reward, read as a Jaccard score over each candidate evidence
 * set. The first set is the baseline (e.g. the shipped retriever's selection);
 * every set is scored, and group-relative advantage prices them against each
 * other. A tight set that covers the gold with no noise scores above a padded
 * one — the token-efficiency signal HORMA trains for.
 */
export function hormaRetrievalReading(
  candidateSets: readonly ReadonlySet<string>[],
  gold: ReadonlySet<string>,
): HormaReading {
  const treatment = candidateSets.map((set) => evidenceRetrievalReward(set, gold));
  const baseline = treatment[0] ?? evidenceRetrievalReward(new Set(), gold);
  const advantage = groupRelativeAdvantage(treatment.map((r) => r.jaccard));
  return { baseline, treatment, advantage };
}

/**
 * SF-AMS survival, read as a capacity-constrained retention of a fixed memory
 * pool. Importance blends salience and entity priors; diversity reinforces
 * novel memories; one survival step with the injected usage bits raises used
 * memories; `strategicEvict` keeps the highest potential under `capacity`.
 * The baseline retains the arrival-order prefix, which is what a deployment
 * with no value function would keep.
 */
export function sfamsRetentionReading(
  candidates: readonly RetentionCandidate[],
  gold: ReadonlySet<string>,
  capacity: number,
  options: SurvivalInstrumentOptions = {},
): SfamsReading {
  const importance = compositeImportance(
    candidates.map((c) => ({ salience: c.salience, entityWeight: c.entityWeight })),
  );
  const similarities = options.similarities ?? candidates.map(() => 0);
  const diversity = candidates.map((_, i) => diversityFactor(similarities[i] ?? 0));
  const phi = candidates.map(() => 0);
  const usage = candidates.map((c) => c.usage);
  const potential = survivalPotential(phi, importance, usage, diversity, {
    ...(options.lambda === undefined ? {} : { lambda: options.lambda }),
  });
  const { kept } = strategicEvict(potential, capacity);
  const keptIds = kept.map((i) => candidates[i]!.id).sort();
  const baselineIds = candidates.slice(0, capacity).map((c) => c.id);
  return {
    baselineKeptIds: baselineIds,
    keptIds,
    goldRecall: recallOf(keptIds, gold),
  };
}

/**
 * Compare one mechanism on a fixed retrieval instance and report a baseline /
 * treatment recall delta. mem0 is the only mechanism that reorders a ranked
 * hit list directly, so this high-level comparator names it; HORMA and SF-AMS
 * are read through their own dedicated reading functions above because their
 * treatment is a reward or a retained set, not a reordered hit list.
 */
export function compareMechanism(
  mechanism: MechanismKind,
  instance: Readonly<{
    gold: ReadonlySet<string>;
    hits: readonly MechanismHit[];
    k: number;
    options?: Mem0InstrumentOptions;
  }>,
): MechanismReading {
  if (mechanism !== 'mem0') {
    throw new Error(
      `compareMechanism supports 'mem0' reordered-hit readings; use ` +
        `${mechanism === 'horma' ? 'hormaRetrievalReading' : 'sfamsRetentionReading'} directly`,
    );
  }
  const reading = mem0RetrievalReading(instance.hits, instance.options ?? {});
  const baselineRecall = recallOf(reading.baselineIds.slice(0, instance.k), instance.gold);
  const treatmentRecall = recallOf(reading.treatmentIds.slice(0, instance.k), instance.gold);
  return {
    mechanism,
    baselineRecall,
    treatmentRecall,
    delta: treatmentRecall - baselineRecall,
  };
}
