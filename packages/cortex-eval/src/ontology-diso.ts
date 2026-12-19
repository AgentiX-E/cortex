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
