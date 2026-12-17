/**
 * The LLMs4OL 2026 scorer: official exact graph similarity, task-group F1 and prediction parsing.
 *
 * ## What is reproduced exactly, and from where
 *
 * `2026/metrics/graph_similarity.py` in `sciknoworg/LLMs4OL-Challenge` defines the exact-match family
 * this module reproduces line for line: triples normalised element-wise (`lower`, trimmed, single
 * spaces), then `edge_f1`, `neighborhood_similarity` (Jaccard over each node's labelled in/out edge
 * sets) and `taxonomy_similarity` (Jaccard over each node's ancestors and descendants in the `is-a`
 * graph), averaged equally into `graph_similarity`. The 2026 overview splits the task-oriented
 * report into Term-Typing (`instance-of`), Taxonomy-Discovery (`is-a`) and Non-Taxonomic-RE (every
 * other relation); this module reports those three rows separately and never folds them together.
 *
 * All three official matching families are implemented as arithmetic. `fuzzy_match` reproduces
 * RapidFuzz's `fuzz.ratio` (normalised Indel similarity over Unicode code points) and scipy's
 * `linear_sum_assignment` (Hungarian assignment on the 1 - similarity cost matrix, threshold 0.90),
 * then replaces aligned predicted triples with their gold counterparts before computing the same
 * three graph rows. `semantic_match` reproduces the official cosine alignment (threshold 0.90) over
 * an embedding table supplied by the caller: the library never loads a model or calls a provider,
 * so the table's model is named at the boundary and a reading can state which vectors produced it.
 *
 * ## What is this repository's own definition, stated rather than implied
 *
 * The 2026 dataset is one flat list of cases, so the task-oriented rows are micro-averaged over the
 * predicted triple sets of all scored cases (one `tp`/`fp`/`fn` sum per group), while the graph
 * similarity rows are macro-averaged per case exactly as the official per-case `evaluate()` call is
 * averaged by a leaderboard. A case with no prediction is scored as an empty prediction and counted
 * in `unpredicted`, not skipped. Every number that is not the official formula is named in the type
 * comments so a report reader can tell the two apart.
 */

import { resolveRetryBudgetMs, resolveTimeoutMs } from './reader-transport.js';

/** Which LLMs4OL 2026 task a dataset belongs to. */
export type Llms4olTask = 'A' | 'B';

/** One ontology triple `[subject, relation, object]` in the dataset's string vocabulary. */
export type Llms4olTriple = readonly [string, string, string];

/** The three task-oriented rows of the 2026 overview. */
export type Llms4olRelationGroup = 'term-typing' | 'taxonomy' | 'non-taxonomic';

/** The official exact-match graph similarity family, plus its equal-weight mean. */
export type Llms4olGraphSimilarity = {
  readonly edgeF1: number;
  readonly neighborhoodSimilarity: number;
  readonly taxonomySimilarity: number;
  readonly graphSimilarity: number;
};

/** The matching families the official script reports. */
export type Llms4olMatchFamily = 'exact' | 'fuzzy' | 'semantic';

/** The default fuzzy threshold from the official script's `fuzzy_match` (`threshold=0.90`). */
export const LLMS4OL_FUZZY_THRESHOLD = 0.9;

/** The default semantic threshold from the official script's `semantic_match` (`threshold=0.90`). */
export const LLMS4OL_SEMANTIC_THRESHOLD = 0.9;

/**
 * Normalised term -> embedding vector, the only input `semantic_match` needs from a model.
 *
 * Keys are the normalised terms the official `normalize` produces; `semantic_match` builds this
 * table from `set(normalize(t) for t in gold + pred)` before aligning. The vector's model is the
 * caller's (the official script uses `nomic-embed-text-v1.5` with unit-normalised vectors), and
 * cosine similarity is used so a provider that does not pre-normalise still yields comparable
 * numbers.
 */
export type Llms4olEmbeddingTable = ReadonlyMap<string, readonly number[]>;

/** Micro precision/recall/F1 for one task-oriented relation group. */
export type Llms4olGroupScore = {
  readonly predicted: number;
  readonly reference: number;
  readonly tp: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
};

/** One case scored against its reference triples. */
export type Llms4olCaseScore = {
  readonly graph: Llms4olGraphSimilarity;
  readonly groups: Readonly<Record<Llms4olRelationGroup, Llms4olGroupScore>>;
  readonly predicted: number;
  readonly reference: number;
  readonly tp: number;
};

/** One case of the harness: its gold triples and the closed vocabulary a proposal is given. */
export type Llms4olCaseInput = {
  readonly id: string;
  readonly task: Llms4olTask;
  readonly gold: readonly Llms4olTriple[];
  readonly initial?: readonly Llms4olTriple[];
  readonly vocabulary?: readonly string[];
};

/** One dataset record as the prompt builder sees it. */
export type Llms4olSample = {
  readonly context: string;
  readonly terms: readonly string[];
  readonly types: readonly string[];
  readonly initial?: readonly Llms4olTriple[];
};

/** The system and user text handed to a chat model. */
export type Llms4olPrompt = {
  readonly system: string;
  readonly user: string;
};

/** One retrieved training demonstration: what the prompt shows and what answer it pairs it with. */
export type Llms4olPromptExample = {
  readonly context: string;
  readonly triples: readonly Llms4olTriple[];
  readonly terms?: readonly string[];
  readonly types?: readonly string[];
  readonly initial?: readonly Llms4olTriple[];
};

/** A candidate for retrieval: its vector and the item the caller gets back when it is selected. */
export type Llms4olRetrievalCandidate<T> = {
  readonly embedding: readonly number[];
  readonly item: T;
};

/** Either the parsed triples (with a count of malformed entries), or why there was no array. */
export type Llms4olParseReading =
  | {
      readonly ok: true;
      readonly triples: readonly Llms4olTriple[];
      readonly rejected: number;
    }
  | { readonly ok: false; readonly reason: 'no-json' | 'not-an-array'; readonly detail: string };

/** One case row in the dataset report. */
export type Llms4olCaseReport = Llms4olCaseScore & {
  readonly id: string;
  readonly missingPrediction: boolean;
};

/** The full dataset report: per case rows, macro graph means and micro task-group rows. */
export type Llms4olDatasetReport = {
  readonly task: Llms4olTask;
  readonly family: Llms4olMatchFamily;
  readonly cases: readonly Llms4olCaseReport[];
  readonly totals: {
    readonly cases: number;
    readonly unpredicted: number;
    readonly predictedTriples: number;
    readonly referenceTriples: number;
    readonly matchedTriples: number;
    readonly macroGraph: Llms4olGraphSimilarity;
    readonly microGroups: Readonly<Record<Llms4olRelationGroup, Llms4olGroupScore>>;
  };
};

/**
 * Scoring options: which official matching family to run, the alignment thresholds, and the
 * embedding table required by the semantic family.
 */
export type Llms4olScoringOptions = {
  readonly family?: Llms4olMatchFamily;
  readonly fuzzyThreshold?: number;
  readonly semanticThreshold?: number;
  readonly embeddings?: Llms4olEmbeddingTable;
};

/** CNY per million tokens, the two rates a budget arithmetic needs. */
export type Llms4olCostRates = {
  readonly promptPerMillionCny: number;
  readonly completionPerMillionCny: number;
};

/**
 * Conservative DeepSeek rates used for the pre-call budget guard: the peak cache-miss input and
 * output prices of the cheapest current model (2 and 8 CNY per million). A call is admitted only if
 * it fits at these rates, so a cheaper off-peak or cached call never exceeds the declared ceiling.
 */
export const LLMS4OL_DEEPSEEK_RATES: Llms4olCostRates = Object.freeze({
  promptPerMillionCny: 2,
  completionPerMillionCny: 8,
});

/**
 * Peak cache-miss rates of the reasoning (Pro) model line, 9 and 27 CNY per million.
 *
 * A budget guard must use the ceiling of the model actually called: the Flash rates underestimate a
 * Pro call by 4.5x on prompt tokens and 3.375x on completion tokens, so a guard built on Flash
 * rates would stop after the ceiling was already crossed.
 */
export const LLMS4OL_DEEPSEEK_PRO_RATES: Llms4olCostRates = Object.freeze({
  promptPerMillionCny: 9,
  completionPerMillionCny: 27,
});

/**
 * The worst-case rates for a DeepSeek model id.
 *
 * `deepseek-chat` is billed as the Flash line today; the Flash family is named explicitly, and any
 * model that carries `pro` or `reasoner`, or that is not recognised at all, is priced at the Pro
 * ceiling. Unknown ids take the expensive side on purpose: guessing cheap is the one error that
 * breaks the budget invariant.
 */
export function llms4olDeepSeekRates(model: string): Llms4olCostRates {
  const lowered = model.trim().toLowerCase();
  if (lowered === 'deepseek-chat' || lowered.includes('flash')) return LLMS4OL_DEEPSEEK_RATES;
  return LLMS4OL_DEEPSEEK_PRO_RATES;
}

/**
 * The completion ceiling for one LLMs4OL call, by task and model line.
 *
 * A reasoning model spends completion tokens on its chain of thought before the answer, so the
 * Flash ceiling (600 on Task B, 900 on Task A) truncates it: the first Pro attempt spent all 600
 * tokens on 50 of 72 calls and returned empty content, scoring 0.2689 instead of an answer, and
 * still hit 4096 tokens on 8 of 40 cases (run 49587730986), losing every triple in those cases.
 * The Pro line therefore gets 12288 tokens; Flash keeps the original ceilings, which cost no more
 * than before. This is a model-line adaptation, not a per-case guess, and the budget guard prices
 * the full ceiling before every call.
 */
export function llms4olMaxCompletionTokens(task: Llms4olTask, model: string): number {
  const rates = llms4olDeepSeekRates(model);
  if (rates === LLMS4OL_DEEPSEEK_PRO_RATES) return 12288;
  return task === 'B' ? 600 : 900;
}

/** Transport deadline fields a thinking line needs and a non-thinking line leaves absent. */
export type Llms4olTransportOptions = {
  readonly timeoutMs?: number;
  readonly retryBudgetMs?: number;
};

/**
 * The per-attempt deadline and retry budget for one LLMs4OL arm.
 *
 * The adapter's defaults are a 60 s deadline and a 120 s retry budget, which are right for a
 * non-reasoning line and demonstrably wrong for a reasoning one: Pro's typing pass produced
 * 6,498 completion tokens over two calls and then failed the third on `The operation was aborted
 * due to timeout` (run `49771679641`). Thinking mode already owns the resolved pair in
 * `reader-transport` (300 s per attempt, 420 s budget, one full attempt plus the non-thinking
 * allowance); this function only decides whether the line is reasoning and forwards that pair so
 * there is one definition of the numbers rather than a second copy here. Pro defaults to thinking
 * enabled at the provider, so `thinking = default` on Pro counts as reasoning; `disabled` never
 * does, and naming an effort without enabling thinking still widens the deadline because a long
 * request that fails at 60 s is the defect being prevented.
 */
export function llms4olTransportOptions(
  model: string,
  thinking: 'default' | 'enabled' | 'disabled',
  reasoningEffort: 'default' | 'low' | 'high' | 'max',
): Llms4olTransportOptions {
  const pro = llms4olDeepSeekRates(model) === LLMS4OL_DEEPSEEK_PRO_RATES;
  const reasoningOn =
    thinking !== 'disabled' && (thinking === 'enabled' || pro || reasoningEffort !== 'default');
  if (!reasoningOn) return Object.freeze({});
  const mode = { type: 'enabled' } as const;
  return Object.freeze({
    timeoutMs: resolveTimeoutMs(mode) as number,
    retryBudgetMs: resolveRetryBudgetMs(mode) as number,
  });
}

/**
 * The two relations every Task A / Task B case may use. The benchmark's gold ontologies are built
 * from these two; an open inventory (`part-of`, `equivalent-class`, ...) in a model answer used to
 * leave hundreds of relation labels the gold cannot contain, each one a false-positive edge in the
 * official graph similarity. A case that hands in an ontology with further relations gets those
 * added by `allowedRelationVocabulary`.
 */
export const LLMS4OL_CORE_RELATIONS = Object.freeze(['is-a', 'instance-of'] as const);

/**
 * The prompt as the Flash runs were recorded with. The closed relation vocabulary is enforced
 * deterministically on the answer (see `constrainPredictedOntology`) rather than by editing this
 * text: changing these lines in the same round moved one Task A typing case from 29 to 4 triples
 * and lowered Term-Typing F1 by 0.74, so the prompt is held for a separate controlled experiment.
 */
const SYSTEM_PROMPT_BASE = [
  'You are an ontology-learning system. Read the passage and return only ontology triples that the passage states.',
  'Use these relation strings exactly: "is-a" (subject is a subclass/kind of object), "instance-of" (subject is a term instantiating a type object), "disjoint-with", "equivalent-class", "part-of".',
  'Return strictly a JSON array of triples [[subject, relation, object], ...] and nothing else: no prose, no code fences.',
  'A single triple must still be nested as [[subject, relation, object]], never a bare [subject, relation, object].',
  'List every triple the passage states; return [] when nothing is stated.',
].join(' ');

/** Normalise one component the way the official `normalize` does. */
function normaliseText(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function normaliseTriple(triple: Llms4olTriple): Llms4olTriple {
  return [normaliseText(triple[0]), normaliseText(triple[1]), normaliseText(triple[2])];
}

function tripleKey(triple: Llms4olTriple): string {
  return `${triple[0]}\u0000${triple[1]}\u0000${triple[2]}`;
}

/**
 * The closed relation vocabulary for one case: the core pair plus every relation string the
 * ontology handed in with the case already uses. Task A hands in none, so it gets the core pair;
 * Task B's initial triples may legitimately contain `disjoint-with` and the like and stay legal.
 */
export function allowedRelationVocabulary(initial: readonly Llms4olTriple[]): readonly string[] {
  const core: readonly string[] = LLMS4OL_CORE_RELATIONS;
  const extras = new Set<string>();
  for (const [, relation] of initial) {
    const key = normaliseText(relation);
    if (key !== '' && !core.includes(key)) extras.add(key);
  }
  return Object.freeze([...core, ...[...extras].sort()]);
}

/** The relation vocabulary and typing role a set of predicted triples must obey. */
export type Llms4olRelationConstraint = {
  /** Admitted relation strings; omitted means no relation filter is applied. */
  readonly allowedRelations?: readonly string[];
  /** Declared types; an `instance-of` whose subject is one of them is dropped. */
  readonly declaredTypes?: readonly string[];
  /** Declared terms and types; both endpoints of a kept triple must belong to them. */
  readonly declaredVocabulary?: readonly string[];
};

/**
 * Enforce the closed relation vocabulary and the typing role on model output.
 *
 * Both filters are structural, not gold-derived: the vocabulary comes from the case's own
 * ontology plus the two core relations, and "a declared type is not an individual" is the
 * definition of the Types vocabulary. Output is normalised, de-duplicated and sorted by key so a
 * report is deterministic.
 */
export function constrainPredictedOntology(
  predicted: readonly Llms4olTriple[],
  constraint: Llms4olRelationConstraint,
): readonly Llms4olTriple[] {
  const allowed =
    constraint.allowedRelations === undefined
      ? null
      : new Set(constraint.allowedRelations.map(normaliseText));
  const types = new Set((constraint.declaredTypes ?? []).map(normaliseText));
  const vocabulary =
    constraint.declaredVocabulary === undefined
      ? null
      : new Set(constraint.declaredVocabulary.map(normaliseText));
  const seen = new Set<string>();
  const kept: Llms4olTriple[] = [];
  for (const raw of predicted) {
    const row = normaliseTriple(raw);
    if (allowed !== null && !allowed.has(row[1])) continue;
    if (row[1] === 'instance-of' && types.has(row[0])) continue;
    if (vocabulary !== null && (!vocabulary.has(row[0]) || !vocabulary.has(row[2]))) continue;
    const key = tripleKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(Object.freeze(row) as Llms4olTriple);
  }
  kept.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(kept);
}

function groupOf(relation: string): Llms4olRelationGroup {
  if (relation === 'instance-of') return 'term-typing';
  if (relation === 'is-a') return 'taxonomy';
  return 'non-taxonomic';
}

function scoreFromCounts(predicted: number, reference: number, tp: number): Llms4olGroupScore {
  const precision = predicted > 0 ? tp / predicted : 0;
  const recall = reference > 0 ? tp / reference : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return Object.freeze({ predicted, reference, tp, precision, recall, f1 });
}

/**
 * Jaccard of two string sets. Callers only pass pairs whose union is non-empty: a neighbourhood
 * node exists because one side has an edge, and the taxonomy loop skips nodes whose two relation
 * sets are both empty — the official `len(union) == 0: continue` guard, applied before this call.
 */
function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let intersection = 0;
  for (const item of left) {
    if (right.has(item)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return intersection / union;
}

/** Directed edge sets per node, with the direction and label encoded — official `get_neighborhood`. */
function neighborhoods(triples: readonly Llms4olTriple[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const add = (node: string, entry: string): void => {
    const existing = map.get(node);
    if (existing === undefined) map.set(node, new Set([entry]));
    else existing.add(entry);
  };
  for (const [subject, relation, object] of triples) {
    add(subject, `OUT\u0000${relation}\u0000${object}`);
    add(object, `IN\u0000${relation}\u0000${subject}`);
  }
  return map;
}

/** The `is-a` graph as successor and predecessor maps, ignoring non-taxonomy relations. */
function taxonomyGraph(triples: readonly Llms4olTriple[]): {
  children: Map<string, Set<string>>;
  parents: Map<string, Set<string>>;
} {
  const children = new Map<string, Set<string>>();
  const parents = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, from: string, to: string): void => {
    const existing = map.get(from);
    if (existing === undefined) map.set(from, new Set([to]));
    else existing.add(to);
  };
  for (const [subject, relation, object] of triples) {
    if (relation !== 'is-a') continue;
    add(children, subject, object);
    add(parents, object, subject);
  }
  return { children, parents };
}

/** Every node reachable from `start` along `edges`, excluding `start` itself. Cycle-safe. */
function reachable(start: string, edges: ReadonlyMap<string, Set<string>>): Set<string> {
  const seen = new Set<string>();
  const stack = [...(edges.get(start) ?? [])];
  while (stack.length > 0) {
    const node = stack.pop() as string;
    if (node === start || seen.has(node)) continue;
    seen.add(node);
    for (const next of edges.get(node) ?? []) stack.push(next);
  }
  return seen;
}

/** The official `exact_match`: four numbers from one gold/predicted pair. */
function exactGraphSimilarity(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
): Llms4olGraphSimilarity {
  const goldKeys = new Set(gold.map(tripleKey));
  const predictedKeys = new Set(predicted.map(tripleKey));
  let edgeF1: number;
  if (goldKeys.size === 0 && predictedKeys.size === 0) {
    edgeF1 = 1;
  } else if (goldKeys.size === 0 || predictedKeys.size === 0) {
    edgeF1 = 0;
  } else {
    let intersection = 0;
    for (const key of goldKeys) {
      if (predictedKeys.has(key)) intersection += 1;
    }
    edgeF1 = (2 * intersection) / (goldKeys.size + predictedKeys.size);
  }

  const goldNeighborhoods = neighborhoods(gold);
  const predictedNeighborhoods = neighborhoods(predicted);
  const neighborhoodNodes = new Set([
    ...goldNeighborhoods.keys(),
    ...predictedNeighborhoods.keys(),
  ]);
  let neighborhoodSum = 0;
  for (const node of neighborhoodNodes) {
    neighborhoodSum += jaccard(
      goldNeighborhoods.get(node) ?? new Set<string>(),
      predictedNeighborhoods.get(node) ?? new Set<string>(),
    );
  }
  const neighborhoodSimilarity =
    neighborhoodNodes.size === 0 ? 0 : neighborhoodSum / neighborhoodNodes.size;

  const goldTaxonomy = taxonomyGraph(gold);
  const predictedTaxonomy = taxonomyGraph(predicted);
  const taxonomyNodes = new Set([
    ...goldTaxonomy.children.keys(),
    ...goldTaxonomy.parents.keys(),
    ...predictedTaxonomy.children.keys(),
    ...predictedTaxonomy.parents.keys(),
  ]);
  let taxonomySum = 0;
  let taxonomyCount = 0;
  for (const node of taxonomyNodes) {
    const goldRelations = new Set([
      ...reachable(node, goldTaxonomy.parents),
      ...reachable(node, goldTaxonomy.children),
    ]);
    const predictedRelations = new Set([
      ...reachable(node, predictedTaxonomy.parents),
      ...reachable(node, predictedTaxonomy.children),
    ]);
    if (goldRelations.size === 0 && predictedRelations.size === 0) continue;
    taxonomyCount += 1;
    taxonomySum += jaccard(goldRelations, predictedRelations);
  }
  const taxonomySimilarity = taxonomyCount === 0 ? 0 : taxonomySum / taxonomyCount;
  const graphSimilarity = (edgeF1 + neighborhoodSimilarity + taxonomySimilarity) / 3;
  return Object.freeze({ edgeF1, neighborhoodSimilarity, taxonomySimilarity, graphSimilarity });
}

/**
 * RapidFuzz's `fuzz.ratio` as a fraction in [0, 1]: the normalised Indel similarity over Unicode
 * code points, `1 - indel / (len(left) + len(right))`, which equals `2 * LCS / (len(left) + len(right))`
 * because an Indel step is one deletion or one insertion. Both empty is identical (1), one empty is
 * disjoint (0) — the same boundary values the official script's `/ 100` leaves in place.
 */
export function llms4olFuzzyRatio(left: string, right: string): number {
  const leftPoints = [...left];
  const rightPoints = [...right];
  if (leftPoints.length === 0 && rightPoints.length === 0) return 1;
  if (leftPoints.length === 0 || rightPoints.length === 0) return 0;
  const rows = leftPoints.length;
  const columns = rightPoints.length;
  let previous = new Array<number>(columns + 1).fill(0);
  let current = new Array<number>(columns + 1).fill(0);
  for (let row = 1; row <= rows; row += 1) {
    current[0] = 0;
    for (let column = 1; column <= columns; column += 1) {
      current[column] =
        leftPoints[row - 1] === rightPoints[column - 1]
          ? previous[column - 1]! + 1
          : Math.max(previous[column]!, current[column - 1]!);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  const lcs = previous[columns]!;
  return (2 * lcs) / (rows + columns);
}

/**
 * Minimum-cost bipartite assignment for a rectangular cost matrix, returning `[row, column]` pairs.
 *
 * This is the Hungarian / Kuhn–Munkres algorithm with potentials, giving the same optimum scipy's
 * `linear_sum_assignment` gives (ties may resolve differently, which cannot change the cost). Every
 * member of the smaller side is assigned exactly once; rows are processed in ascending order when
 * rows <= columns and pairs are returned in ascending row order in both orientations.
 */
function minimumCostPairs(
  cost: readonly (readonly number[])[],
): readonly (readonly [number, number])[] {
  // Callers only pass a non-empty rectangular matrix: alignPredictedTriplesFuzzy returns early
  // unless both gold and predicted have at least one normalised triple.
  const rows = cost.length;
  const columns = cost[0]!.length;
  const transposed = rows > columns;
  const n = transposed ? columns : rows;
  const m = transposed ? rows : columns;
  const at = (row: number, column: number): number =>
    transposed ? cost[column]![row]! : cost[row]![column]!;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= m; j += 1) {
        if (used[j]) continue;
        const cur = at(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j += 1) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else {
          minv[j] = minv[j]! - delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const pairs: [number, number][] = [];
  for (let j = 1; j <= m; j += 1) {
    if (p[j] === 0) continue;
    if (transposed) pairs.push([j - 1, p[j]! - 1]);
    else pairs.push([p[j]! - 1, j - 1]);
  }
  pairs.sort((left, right) => left[0] - right[0]);
  return Object.freeze(pairs.map((pair) => Object.freeze(pair) as readonly [number, number]));
}

function tripleFuzzySimilarity(left: Llms4olTriple, right: Llms4olTriple): number {
  return (
    (llms4olFuzzyRatio(left[0], right[0]) +
      llms4olFuzzyRatio(left[1], right[1]) +
      llms4olFuzzyRatio(left[2], right[2])) /
    3
  );
}

function alignPredictedRows(
  goldRows: readonly Llms4olTriple[],
  predictedRows: readonly Llms4olTriple[],
  similarityOf: (predictedRow: Llms4olTriple, goldRow: Llms4olTriple) => number,
  threshold: number,
): readonly Llms4olTriple[] {
  if (goldRows.length === 0 || predictedRows.length === 0) return Object.freeze(predictedRows);
  const cost = predictedRows.map((predictedRow) =>
    goldRows.map((goldRow) => 1 - similarityOf(predictedRow, goldRow)),
  );
  const aligned = [...predictedRows];
  for (const [row, column] of minimumCostPairs(cost)) {
    const similarity = 1 - cost[row]![column]!;
    // A tiny epsilon keeps a similarity that is mathematically 0.9 from failing on binary drift.
    if (similarity + 1e-12 >= threshold) aligned[row] = goldRows[column]!;
  }
  return Object.freeze(aligned.map((row) => Object.freeze(row) as Llms4olTriple));
}

/**
 * The official `align_triples_fuzzy`: align normalised predicted triples to normalised gold triples
 * with a minimum-cost assignment on `1 - triple similarity`, then substitute the gold triple for
 * every aligned pair whose similarity reaches `threshold`. Unaligned or low-similarity predictions
 * are kept as written. Both inputs are normalised first, exactly as the official function does.
 */
export function alignPredictedTriplesFuzzy(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
  threshold: number = LLMS4OL_FUZZY_THRESHOLD,
): readonly Llms4olTriple[] {
  const goldRows = gold.map(normaliseTriple);
  const predictedRows = predicted.map(normaliseTriple);
  return alignPredictedRows(goldRows, predictedRows, tripleFuzzySimilarity, threshold);
}

/**
 * Cosine similarity of two vectors, with a dimension mismatch refused rather than padded. A zero
 * vector has no direction and scores 0 against everything; the official model emits unit vectors,
 * where this equals the dot product `triple_similarity_semantic` uses.
 */
export function llms4olCosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    throw new RangeError(`embedding dimensions differ: ${left.length} vs ${right.length}`);
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

/**
 * Rank retrieval candidates by cosine similarity to one query and return the top `topK` items.
 *
 * The order is deterministic: equal scores keep the candidate order the caller supplied, so two
 * runs over the same training file (sorted by id before this call) select the same demonstrations.
 * A negative or fractional `topK` is refused, `topK: 0` selects nothing, and a dimension mismatch
 * is refused by the cosine rather than padded. Zero vectors score `0`, so a blank candidate can
 * never outrank a real match.
 */
export function selectRetrievedExamples<T>(
  query: readonly number[],
  candidates: readonly Llms4olRetrievalCandidate<T>[],
  topK: number,
): readonly T[] {
  if (!Number.isSafeInteger(topK) || topK < 0) {
    throw new RangeError(`topK must be a non-negative integer, received ${String(topK)}`);
  }
  if (topK === 0) return [];
  const scored = candidates.map((candidate, index) => ({
    index,
    item: candidate.item,
    score: llms4olCosineSimilarity(query, candidate.embedding),
  }));
  scored.sort((left, right) =>
    left.score === right.score ? left.index - right.index : right.score - left.score,
  );
  return scored.slice(0, topK).map((entry) => entry.item);
}

function tripleSemanticSimilarity(
  left: Llms4olTriple,
  right: Llms4olTriple,
  embeddings: Llms4olEmbeddingTable,
): number {
  const component = (a: string, b: string): number => {
    const leftVector = embeddings.get(a);
    const rightVector = embeddings.get(b);
    if (leftVector === undefined) {
      throw new RangeError(`embedding table has no vector for term ${JSON.stringify(a)}`);
    }
    if (rightVector === undefined) {
      throw new RangeError(`embedding table has no vector for term ${JSON.stringify(b)}`);
    }
    return llms4olCosineSimilarity(leftVector, rightVector);
  };
  return (
    (component(left[0], right[0]) + component(left[1], right[1]) + component(left[2], right[2])) / 3
  );
}

/**
 * The official `align_triples_semantic`: the fuzzy alignment's Hungarian assignment over cosine
 * triple similarity from the caller's embedding table, at the official `semantic_match` threshold
 * of 0.90 (the helper's own default 0.80 is overridden by the caller in the official script).
 */
export function alignPredictedTriplesSemantic(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
  embeddings: Llms4olEmbeddingTable,
  threshold: number = LLMS4OL_SEMANTIC_THRESHOLD,
): readonly Llms4olTriple[] {
  const goldRows = gold.map(normaliseTriple);
  const predictedRows = predicted.map(normaliseTriple);
  return alignPredictedRows(
    goldRows,
    predictedRows,
    (left, right) => tripleSemanticSimilarity(left, right, embeddings),
    threshold,
  );
}

function scoreNormalisedCase(
  goldRows: readonly Llms4olTriple[],
  predictedRows: readonly Llms4olTriple[],
  graphPredictedRows: readonly Llms4olTriple[] = predictedRows,
): Llms4olCaseScore {
  const groups: Record<Llms4olRelationGroup, Llms4olGroupScore> = {
    'term-typing': scoreFromCounts(0, 0, 0),
    taxonomy: scoreFromCounts(0, 0, 0),
    'non-taxonomic': scoreFromCounts(0, 0, 0),
  };
  const names: Llms4olRelationGroup[] = ['term-typing', 'taxonomy', 'non-taxonomic'];
  for (const group of names) {
    const goldSet = new Set(goldRows.filter((row) => groupOf(row[1]) === group).map(tripleKey));
    const predictedSet = new Set(
      predictedRows.filter((row) => groupOf(row[1]) === group).map(tripleKey),
    );
    let tp = 0;
    for (const key of goldSet) {
      if (predictedSet.has(key)) tp += 1;
    }
    groups[group] = scoreFromCounts(predictedSet.size, goldSet.size, tp);
  }
  const goldKeys = new Set(goldRows.map(tripleKey));
  const predictedKeys = new Set(predictedRows.map(tripleKey));
  let tp = 0;
  for (const key of goldKeys) {
    if (predictedKeys.has(key)) tp += 1;
  }
  return Object.freeze({
    graph: exactGraphSimilarity(goldRows, graphPredictedRows),
    groups: Object.freeze(groups),
    predicted: predictedKeys.size,
    reference: goldKeys.size,
    tp,
  });
}

/** Score one case under the exact family: graph similarity plus its three task-group rows. */
export function scoreLlms4olCase(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
): Llms4olCaseScore {
  return scoreNormalisedCase(gold.map(normaliseTriple), predicted.map(normaliseTriple));
}

/** Score one case under the fuzzy family (alignment first, then the same graph and task rows). */
export function scoreLlms4olCaseFuzzy(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
  threshold: number = LLMS4OL_FUZZY_THRESHOLD,
): Llms4olCaseScore {
  const goldRows = gold.map(normaliseTriple);
  const predictedRows = predicted.map(normaliseTriple);
  const aligned = alignPredictedTriplesFuzzy(gold, predicted, threshold);
  // The official script defines fuzzy_match for the graph rows only; the task-group rows stay on
  // the exact predicted set so alignment cannot inflate Term-Typing or Taxonomy precision.
  return scoreNormalisedCase(goldRows, predictedRows, aligned);
}

/** Score one case under the semantic family (cosine alignment first, then the same graph rows). */
export function scoreLlms4olCaseSemantic(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
  embeddings: Llms4olEmbeddingTable,
  threshold: number = LLMS4OL_SEMANTIC_THRESHOLD,
): Llms4olCaseScore {
  const goldRows = gold.map(normaliseTriple);
  const predictedRows = predicted.map(normaliseTriple);
  const aligned = alignPredictedTriplesSemantic(gold, predicted, embeddings, threshold);
  // Same rule as the fuzzy family: alignment changes the graph rows, not the exact task rows.
  return scoreNormalisedCase(goldRows, predictedRows, aligned);
}

/**
 * How many entries of a JSON array are complete triple claims.
 *
 * A candidate span is ranked by this count rather than by position: a model that writes a format
 * example (`["subject", "relation", "object"]`) before its answer produces a valid JSON array with
 * zero triple entries, and choosing the first valid span would score the example instead of the
 * answer.
 */
function countValidTriples(array: readonly unknown[]): number {
  if (isFlatTriple(array)) return 1;
  let valid = 0;
  for (const entry of array) {
    if (isTripleEntry(entry)) valid += 1;
  }
  return valid;
}

function isFlatTriple(value: readonly unknown[]): value is [string, string, string] {
  return (
    value.length === 3 &&
    value.every((part) => typeof part === 'string' && normaliseText(part) !== '')
  );
}

function isTripleEntry(value: unknown): value is [string, string, string] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((part) => typeof part === 'string' && normaliseText(part) !== '')
  );
}

/**
 * Parse and normalise a model answer into triples; malformed entries are counted, not thrown.
 *
 * The answer may be a bare JSON array, a `{"triples": [...]}` wrapper, or an array embedded in prose
 * and code fences. When the whole text is not JSON, every `[`…`]` span is parsed and the span with
 * the most well-formed triple entries wins (ties by array length, then by first seen), so trailing
 * bracketed prose cannot hide the answer and a format example cannot be mistaken for it. A top-level
 * JSON value that is neither an array nor a `{triples: [...]}` wrapper is refused by name.
 */
export function parsePredictedTriples(text: string): Llms4olParseReading {
  const trimmed = text.trim();
  let parsed: unknown;
  let found = false;
  try {
    parsed = JSON.parse(trimmed);
    found = true;
  } catch {
    // handled by the span scan below
  }
  if (!found) {
    const starts = [...trimmed.matchAll(/\[/g)].map((match) => match.index);
    const ends = [...trimmed.matchAll(/\]/g)].map((match) => match.index).reverse();
    if (starts.length === 0 || ends.length === 0) {
      return Object.freeze({
        ok: false as const,
        reason: 'no-json' as const,
        detail: 'the completion contains no JSON array',
      });
    }
    let best:
      { readonly array: unknown[]; readonly valid: number; readonly width: number } | undefined;
    for (const start of starts) {
      for (const end of ends) {
        if (end <= start) continue;
        let value: unknown[];
        try {
          value = JSON.parse(trimmed.slice(start, end + 1)) as unknown[];
        } catch {
          continue;
        }
        const valid = countValidTriples(value);
        // A flat [subject, relation, object] is one triple, not three entries, so it must not
        // outrank a nested array on raw length alone.
        const width = isFlatTriple(value) ? 1 : value.length;
        if (
          best === undefined ||
          valid > best.valid ||
          (valid === best.valid && width > best.width)
        ) {
          best = { array: value, valid, width };
        }
      }
    }
    if (best === undefined) {
      return Object.freeze({
        ok: false as const,
        reason: 'no-json' as const,
        detail: 'no bracketed span is valid JSON',
      });
    }
    parsed = best.array;
  }
  let entries: unknown;
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (
    typeof parsed === 'object' &&
    parsed !== null &&
    Array.isArray((parsed as Record<string, unknown>)['triples'])
  ) {
    entries = (parsed as Record<string, unknown>)['triples'];
  } else {
    return Object.freeze({
      ok: false as const,
      reason: 'not-an-array' as const,
      detail: `expected a JSON array, found ${typeof parsed}`,
    });
  }
  const seen = new Set<string>();
  const triples: Llms4olTriple[] = [];
  let rejected = 0;
  if (
    Array.isArray(entries) &&
    entries.length === 3 &&
    entries.every((part) => typeof part === 'string')
  ) {
    const flat: Llms4olTriple = [entries[0] as string, entries[1] as string, entries[2] as string];
    const row = normaliseTriple(flat);
    if (row[0] === '' || row[1] === '' || row[2] === '') {
      return Object.freeze({ ok: true as const, triples: Object.freeze([]), rejected: 1 });
    }
    return Object.freeze({
      ok: true as const,
      triples: Object.freeze([Object.freeze(row) as Llms4olTriple]),
      rejected: 0,
    });
  }
  for (const entry of entries as unknown[]) {
    if (!isTripleEntry(entry)) {
      rejected += 1;
      continue;
    }
    const row = normaliseTriple(entry);
    const key = tripleKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    triples.push(Object.freeze(row) as Llms4olTriple);
  }
  return Object.freeze({ ok: true as const, triples: Object.freeze(triples), rejected });
}

/** The closed-vocabulary filter for Task B: new triples only, both endpoints declared. */
export function constrainReusePrediction(
  predicted: readonly Llms4olTriple[],
  initial: readonly Llms4olTriple[],
  vocabulary: readonly string[],
): readonly Llms4olTriple[] {
  const allowed = new Set(vocabulary.map(normaliseText));
  const existing = new Set(initial.map(normaliseTriple).map(tripleKey));
  const seen = new Set<string>();
  const kept: Llms4olTriple[] = [];
  for (const raw of predicted) {
    const row = normaliseTriple(raw);
    if (!allowed.has(row[0]) || !allowed.has(row[2])) continue;
    const key = tripleKey(row);
    if (existing.has(key) || seen.has(key)) continue;
    seen.add(key);
    kept.push(Object.freeze(row) as Llms4olTriple);
  }
  kept.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(kept);
}

/**
 * The Task B vocabulary items that can only be placed by classifying their own wording: types
 * that the passage never names and that no existing triple connects. Every one of them still has
 * a place in the extended ontology; the passage states the surrounding hierarchy and the item's
 * name carries its parent, so they are listed explicitly for a focused classification pass instead
 * of being left for the free-generation call to overlook.
 */
export function unplacedVocabularyTypes(
  context: string,
  types: readonly string[],
  initial: readonly Llms4olTriple[],
): readonly string[] {
  const text = normaliseText(context);
  const endpoints = new Set<string>();
  for (const [subject, , object] of initial) {
    endpoints.add(normaliseText(subject));
    endpoints.add(normaliseText(object));
  }
  const seen = new Set<string>();
  const unplaced: string[] = [];
  for (const type of types) {
    const key = normaliseText(type);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    if (endpoints.has(key)) continue;
    if (text.includes(key)) continue;
    unplaced.push(type);
  }
  return Object.freeze(unplaced);
}

/**
 * Build the focused Task B completion prompt for the unplaced vocabulary types of one case.
 *
 * The baseline prompt asks for the triples the passage states, which cannot surface an item the
 * passage never names; this prompt narrows the question to that item's parent in the closed Types
 * vocabulary and states that the parent must be chosen from the item's wording, domain meaning and
 * the passage topic. It never asks for anything outside the listed items, so the completion stays
 * a closed-vocabulary classification rather than a second open extraction pass.
 */
export function buildLlms4olCompletionPrompt(
  sample: Llms4olSample,
  unplaced: readonly string[],
  options: { readonly maxContextChars?: number } = {},
): Llms4olPrompt {
  const cap = options.maxContextChars ?? 6000;
  const context = sample.context.slice(0, cap);
  const list = (items: readonly string[]): string =>
    items.length === 0 ? '(none)' : items.join(' | ');
  const initial = JSON.stringify(sample.initial ?? []);
  return Object.freeze({
    system: SYSTEM_PROMPT_BASE,
    user: [
      'Passage:',
      context,
      '',
      `Types (closed vocabulary): ${list(sample.types)}`,
      `Terms (closed vocabulary): ${list(sample.terms)}`,
      `Existing ontology triples (do not repeat): ${initial}`,
      '',
      `Unplaced types (not named in the passage and absent from the existing triples): ${list(unplaced)}`,
      '',
      'Completion rules:',
      '- Classify every unplaced type listed above, one new triple per unplaced type.',
      '- Attach it with "is-a" to its most specific parent type from the Types closed vocabulary, or with "instance-of" when the entry names an individual instance.',
      '- The passage does not name these entries; infer the parent from the wording and domain meaning of the entry and from the hierarchy the passage and existing triples describe.',
      '- The subject of each new triple must be one of the unplaced types; use the exact spelling of the vocabulary entries.',
      'Return the JSON array of new triples now.',
    ].join('\n'),
  });
}

/**
 * Merge a focused completion pass into prior Task B predictions: prior triples are kept, and the
 * completion adds only new triples whose subject is one of that case's unplaced types, both
 * endpoints are declared in the closed vocabulary and the triple is not already in the initial
 * ontology. The union is sorted by triple key so a report is deterministic.
 */
export function mergeCompletionPredictions(
  prior: readonly Llms4olTriple[],
  completion: readonly Llms4olTriple[],
  initial: readonly Llms4olTriple[],
  vocabulary: readonly string[],
  unplaced: readonly string[],
): readonly Llms4olTriple[] {
  const unplacedKeys = new Set(unplaced.map(normaliseText));
  const added = constrainReusePrediction(completion, initial, vocabulary).filter(([subject]) =>
    unplacedKeys.has(normaliseText(subject)),
  );
  const merged = new Map<string, Llms4olTriple>();
  for (const triple of constrainReusePrediction(prior, initial, vocabulary)) {
    merged.set(tripleKey(triple), triple);
  }
  for (const triple of added) merged.set(tripleKey(triple), triple);
  const out = [...merged.values()];
  out.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(out);
}

/**
 * The Task B terms that the supplied placed triples do not type yet.
 *
 * A term is placed only when a placed triple makes it the subject of an `instance-of` whose
 * object is one of the declared types: a triple that points a term at a non-type, or an
 * `instance-of` whose subject is not a declared term, does not count as a placement. The caller
 * passes the prior predictions as the placed set rather than the initial ontology, because a Task
 * B extension can refine a term the initial ontology already typed differently. Terms are
 * normalised and deduplicated the way the closed-vocabulary filter normalises them, and the first
 * declared spelling of each surviving term is returned.
 */
export function unplacedVocabularyTerms(
  sample: Pick<Llms4olSample, 'terms' | 'types' | 'initial'>,
  placed: readonly Llms4olTriple[] = sample.initial ?? [],
): readonly string[] {
  const declaredTerms = new Set<string>();
  const terms: string[] = [];
  for (const term of sample.terms) {
    const key = normaliseText(term);
    if (key === '' || declaredTerms.has(key)) continue;
    declaredTerms.add(key);
    terms.push(term);
  }
  const declaredTypes = new Set<string>();
  for (const type of sample.types) {
    const key = normaliseText(type);
    if (key !== '') declaredTypes.add(key);
  }
  const placedTerms = new Set<string>();
  for (const [subject, relation, object] of placed) {
    if (normaliseText(relation) !== 'instance-of') continue;
    const subjectKey = normaliseText(subject);
    if (!declaredTerms.has(subjectKey)) continue;
    if (!declaredTypes.has(normaliseText(object))) continue;
    placedTerms.add(subjectKey);
  }
  const unplaced = terms.filter((term) => !placedTerms.has(normaliseText(term)));
  return Object.freeze(unplaced);
}

/**
 * The zero-token assignment a single-type vocabulary forces.
 *
 * When the Types vocabulary declares exactly one type, every declared term can only be an instance
 * of that type: there is no other declared object for `instance-of`. The assignment is computed
 * from the closed vocabulary alone, with no call and no context, and an ambiguous or empty type
 * space returns an empty list so the caller asks the model instead of guessing.
 */
export function singleTypeAssignments(
  terms: readonly string[],
  types: readonly string[],
): readonly Llms4olTriple[] {
  const uniqueTypes = new Set<string>();
  let target: string | null = null;
  for (const raw of types) {
    const key = normaliseText(raw);
    if (key === '') continue;
    uniqueTypes.add(key);
    if (target === null) target = raw.trim();
  }
  if (uniqueTypes.size !== 1 || target === null) return Object.freeze([]);
  const seen = new Set<string>();
  const assigned: Llms4olTriple[] = [];
  for (const term of terms) {
    const key = normaliseText(term);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    assigned.push(Object.freeze([term.trim(), 'instance-of', target]) as Llms4olTriple);
  }
  return Object.freeze(assigned);
}

/**
 * Build the focused Task B term-typing prompt for the terms no existing triple places yet.
 *
 * Task B's closed vocabulary separates Terms (individual terms) from Types (classes): a term is
 * placed by an `instance-of` triple into one declared type. The baseline free-generation prompt
 * can overlook terms when the passage is long or repetitive, so this prompt lists only the still
 * unplaced terms and asks for exactly one `instance-of` placement per term, bounded to the two
 * closed vocabularies. It never asks for new terms or types.
 */
export function buildLlms4olTermTypingPrompt(
  sample: Llms4olSample,
  unplaced: readonly string[],
  options: { readonly maxContextChars?: number } = {},
): Llms4olPrompt {
  const cap = options.maxContextChars ?? 6000;
  const context = sample.context.slice(0, cap);
  const list = (items: readonly string[]): string =>
    items.length === 0 ? '(none)' : items.join(' | ');
  const initial = JSON.stringify(sample.initial ?? []);
  return Object.freeze({
    system: SYSTEM_PROMPT_BASE,
    user: [
      'Passage:',
      context,
      '',
      `Types (closed vocabulary): ${list(sample.types)}`,
      `Terms (closed vocabulary): ${list(sample.terms)}`,
      `Existing ontology triples (do not repeat): ${initial}`,
      '',
      `Unplaced terms (declared in the Terms vocabulary and not yet placed by an existing triple): ${list(unplaced)}`,
      '',
      'Term typing rules:',
      '- For every unplaced term listed above, add exactly one new triple whose relation is "instance-of" and whose object is one declared type from the Types closed vocabulary.',
      '- The subject of each new triple must be one of the unplaced terms; use the exact spelling of the vocabulary entries.',
      '- Never use "instance-of" with a subject that is not in the Terms vocabulary or with an object that is not in the Types vocabulary.',
      '- Choose the type from the existing "instance-of" examples, the passage, and the wording and domain meaning of the term.',
      '- Prefer the declared type that existing "instance-of" examples use for comparable terms over a more specific class that the existing triples only declare as a subclass.',
      '- A term in the unplaced list can already be the subject of an existing triple with a different type; still add the new "instance-of" triple requested for it.',
      'Return the JSON array of new triples now.',
    ].join('\n'),
  });
}

/**
 * Merge a focused term-typing pass into prior Task B predictions.
 *
 * The closed vocabulary is enforced on both sides: every `instance-of` surviving the merge must
 * connect a declared term to a declared type, so a prior `instance-of` whose subject is not a
 * declared term (a self-typing class, for example) or whose object is not a declared type is
 * removed rather than kept. A typed term carries at most one type, and the focused typing triple
 * replaces any prior `instance-of` for that term because it is the later, narrower pass; all other
 * relations are preserved. The result is sorted by triple key so a report is deterministic.
 */
export function mergeTermTypingPredictions(
  prior: readonly Llms4olTriple[],
  typing: readonly Llms4olTriple[],
  initial: readonly Llms4olTriple[],
  vocabulary: readonly string[],
  terms: readonly string[],
  types: readonly string[],
): readonly Llms4olTriple[] {
  const termKeys = new Set<string>();
  for (const term of terms) {
    const key = normaliseText(term);
    if (key !== '') termKeys.add(key);
  }
  const typeKeys = new Set<string>();
  for (const type of types) {
    const key = normaliseText(type);
    if (key !== '') typeKeys.add(key);
  }
  const isLegalInstanceOf = (triple: Llms4olTriple): boolean =>
    termKeys.has(normaliseText(triple[0])) && typeKeys.has(normaliseText(triple[2]));
  const base = constrainReusePrediction(prior, initial, vocabulary).filter(
    (triple) => normaliseText(triple[1]) !== 'instance-of' || isLegalInstanceOf(triple),
  );
  const focused = constrainReusePrediction(typing, initial, vocabulary).filter(
    (triple) => normaliseText(triple[1]) === 'instance-of' && isLegalInstanceOf(triple),
  );
  const bySubject = new Map<string, Llms4olTriple>();
  for (const triple of focused) {
    const subject = normaliseText(triple[0]);
    if (!bySubject.has(subject)) bySubject.set(subject, triple);
  }
  const merged = new Map<string, Llms4olTriple>();
  for (const triple of base) {
    if (normaliseText(triple[1]) === 'instance-of' && bySubject.has(normaliseText(triple[0]))) {
      continue;
    }
    merged.set(tripleKey(triple), triple);
  }
  for (const triple of bySubject.values()) merged.set(tripleKey(triple), triple);
  const out = [...merged.values()];
  out.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(out);
}

/**
 * The surface spelling of a vocabulary identifier in ontology triples.
 *
 * Task A publishes some Terms and Types as underscore-separated identifiers (`mm_topic_7252`), while
 * the triples it states and the official scorer's `normalize` use natural-language text with single
 * spaces. Expanding underscores gives both the prompt and the closed-vocabulary match the spelling
 * the triples use; the official normalise (case and whitespace only) is left untouched for scoring.
 */
export function vocabularySurfaceText(value: string): string {
  return normaliseText(value).replace(/_/gu, ' ');
}

/**
 * Canonicalise a Task A prediction's spelling and enforce its closed term vocabulary.
 *
 * Every endpoint is expanded to its surface spelling and de-duplicated. `instance-of` is closed:
 * its subject must be a declared term and its object a declared type, so a case that declares no
 * terms has no `instance-of` triple at all, and a self-typing triple or one outside the two
 * vocabularies is removed. Every other relation is kept as stated because the passage can name
 * subclasses beyond the declared Types. The result is sorted by triple key and frozen.
 */
export function restrictTaskATermTyping(
  predicted: readonly Llms4olTriple[],
  terms: readonly string[],
  types: readonly string[],
): readonly Llms4olTriple[] {
  const termKeys = new Set<string>();
  for (const term of terms) {
    const key = vocabularySurfaceText(term);
    if (key !== '') termKeys.add(key);
  }
  const typeKeys = new Set<string>();
  for (const type of types) {
    const key = vocabularySurfaceText(type);
    if (key !== '') typeKeys.add(key);
  }
  const seen = new Set<string>();
  const kept: Llms4olTriple[] = [];
  for (const [subject, relation, object] of predicted) {
    const row = Object.freeze([
      vocabularySurfaceText(subject),
      normaliseText(relation),
      vocabularySurfaceText(object),
    ]) as Llms4olTriple;
    if (row[1] === 'instance-of') {
      if (!termKeys.has(row[0]) || !typeKeys.has(row[2]) || row[0] === row[2]) continue;
    }
    const key = tripleKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(row);
  }
  kept.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(kept);
}

/**
 * Task A terms that no legal predicted `instance-of` places into a declared type yet.
 *
 * Terms are expanded to their surface spelling and de-duplicated, so the focused prompt and the
 * merge refer to the same strings the closed vocabulary admits. A placement only counts when the
 * subject is a declared term, the object a declared type and the two differ.
 */
export function unplacedTaskATerms(
  predicted: readonly Llms4olTriple[],
  terms: readonly string[],
  types: readonly string[],
): readonly string[] {
  const typeKeys = new Set<string>();
  for (const type of types) {
    const key = vocabularySurfaceText(type);
    if (key !== '') typeKeys.add(key);
  }
  const declared: string[] = [];
  const declaredKeys = new Set<string>();
  for (const term of terms) {
    const key = vocabularySurfaceText(term);
    if (key === '' || declaredKeys.has(key)) continue;
    declaredKeys.add(key);
    declared.push(key);
  }
  const placed = new Set<string>();
  for (const [subject, relation, object] of predicted) {
    if (normaliseText(relation) !== 'instance-of') continue;
    const subjectKey = vocabularySurfaceText(subject);
    const objectKey = vocabularySurfaceText(object);
    if (subjectKey !== objectKey && declaredKeys.has(subjectKey) && typeKeys.has(objectKey)) {
      placed.add(subjectKey);
    }
  }
  return Object.freeze(declared.filter((term) => !placed.has(term)));
}

/**
 * Merge a focused Task A term-typing pass into prior predictions.
 *
 * The constrained prior keeps every non-typing relation and only legal `instance-of` rows. A
 * focused typing triple is legal under the same closed vocabulary, and the first focused triple for
 * a term replaces every prior `instance-of` of that term because the focused pass is the later,
 * narrower answer; focused triples with any other relation are ignored. The result is sorted by
 * triple key and frozen.
 */
export function mergeTaskATermTypingPredictions(
  prior: readonly Llms4olTriple[],
  typing: readonly Llms4olTriple[],
  terms: readonly string[],
  types: readonly string[],
): readonly Llms4olTriple[] {
  const base = restrictTaskATermTyping(prior, terms, types);
  const focused = restrictTaskATermTyping(typing, terms, types).filter(
    ([, relation]) => relation === 'instance-of',
  );
  const bySubject = new Map<string, Llms4olTriple>();
  for (const triple of focused) {
    if (!bySubject.has(triple[0])) bySubject.set(triple[0], triple);
  }
  const merged = new Map<string, Llms4olTriple>();
  for (const triple of base) {
    if (triple[1] === 'instance-of' && bySubject.has(triple[0])) continue;
    merged.set(tripleKey(triple), triple);
  }
  for (const triple of bySubject.values()) merged.set(tripleKey(triple), triple);
  const out = [...merged.values()];
  out.sort((left, right) => tripleKey(left).localeCompare(tripleKey(right)));
  return Object.freeze(out);
}

/** Build the system/user pair for one sample; the context is capped to bound the call's bill. */
export function buildLlms4olPrompt(
  task: Llms4olTask,
  sample: Llms4olSample,
  options: {
    readonly maxContextChars?: number;
    readonly variant?: 'baseline' | 'closed-vocabulary';
    readonly examples?: readonly Llms4olPromptExample[];
    readonly exampleContextChars?: number;
  } = {},
): Llms4olPrompt {
  const cap = options.maxContextChars ?? 6000;
  const exampleCap = options.exampleContextChars ?? 1500;
  const context = sample.context.slice(0, cap);
  const list = (items: readonly string[]): string =>
    items.length === 0 ? '(none)' : items.join(' | ');
  const vocabulary = [
    `Types (closed vocabulary): ${list(sample.types)}`,
    `Terms (closed vocabulary): ${list(sample.terms)}`,
  ].join('\n');
  const exampleLines: string[] = [];
  if (options.examples !== undefined && options.examples.length > 0) {
    exampleLines.push(
      'Examples (retrieved from the training split; use them only as format and reasoning demonstrations, never copy their terms):',
    );
    for (const [index, example] of options.examples.entries()) {
      exampleLines.push(`Example ${index + 1}:`);
      exampleLines.push('Passage:');
      exampleLines.push(example.context.slice(0, exampleCap));
      if (example.types !== undefined) {
        exampleLines.push(`Types (closed vocabulary): ${list(example.types)}`);
      }
      if (example.terms !== undefined) {
        exampleLines.push(`Terms (closed vocabulary): ${list(example.terms)}`);
      }
      if (example.initial !== undefined) {
        exampleLines.push(
          `Existing ontology triples (do not repeat): ${JSON.stringify(example.initial)}`,
        );
      }
      exampleLines.push(
        `${task === 'A' ? 'Triples' : 'Extension triples'}: ${JSON.stringify(example.triples)}`,
      );
      exampleLines.push('');
    }
    exampleLines.push('Now solve the following case.', '');
  }
  if (task === 'A') {
    return Object.freeze({
      system: SYSTEM_PROMPT_BASE,
      user: [
        ...exampleLines,
        'Passage:',
        context,
        '',
        vocabulary,
        '',
        'Construct the primitive ontology that the passage states. Use the exact spelling of the terms and types in the passage.',
        'Return the JSON array of triples now.',
      ].join('\n'),
    });
  }
  const initial = JSON.stringify(sample.initial ?? []);
  const closing =
    options.variant === 'closed-vocabulary'
      ? [
          'Closed-vocabulary rules:',
          '- Every type in the Types vocabulary that is not an endpoint of an existing triple and every term in the Terms vocabulary must be placed: use the passage categories and the wording of each item to choose the most specific type in the Types vocabulary it belongs to.',
          '- Use "is-a" when the subject is a subclass or kind of the object, and "instance-of" when the subject is an individual term and the object is a type.',
          '- Do not omit a vocabulary item merely because the passage does not name it; infer its place from the passage and the vocabulary wording.',
        ]
      : [];
  return Object.freeze({
    system: SYSTEM_PROMPT_BASE,
    user: [
      ...exampleLines,
      'Passage:',
      context,
      '',
      vocabulary,
      `Existing ontology triples (do not repeat): ${initial}`,
      '',
      ...closing,
      'Add only the new triples that the passage states as an extension of the existing ontology, using only terms from the closed vocabulary.',
      'Return the JSON array of new triples now.',
    ].join('\n'),
  });
}

/** A conservative upper bound on prompt tokens: one token per three characters. */
export function estimateTokenUpperBound(text: string): number {
  return Math.ceil(text.length / 3);
}

/** CNY cost of one call's token counts at declared rates. */
export function estimateCallCostCny(
  promptTokens: number,
  completionTokens: number,
  rates: Llms4olCostRates,
): number {
  return (
    (promptTokens * rates.promptPerMillionCny + completionTokens * rates.completionPerMillionCny) /
    1_000_000
  );
}

/**
 * Whether the next call's worst case fits the remaining budget.
 *
 * The comparison allows a one-nano-yuan epsilon because the sum of fractional rates is computed in
 * binary floating point, and `0.1 + 0.2 > 0.3` must not stop a run that is exactly on its ceiling.
 */
export function canAffordCall(
  spentCny: number,
  budgetCny: number,
  promptTokens: number,
  maxCompletionTokens: number,
  rates: Llms4olCostRates,
): boolean {
  const worst = estimateCallCostCny(promptTokens, maxCompletionTokens, rates);
  return spentCny + worst <= budgetCny + 1e-9;
}

/** Score a dataset against per-case predictions; order is by case id and missing means empty. */
export function scoreLlms4olDataset(
  task: Llms4olTask,
  cases: readonly Llms4olCaseInput[],
  predictions: ReadonlyMap<string, readonly Llms4olTriple[]>,
  options: Llms4olScoringOptions = {},
): Llms4olDatasetReport {
  const family = options.family ?? 'exact';
  const semantic = family === 'semantic';
  const semanticTable = options.embeddings;
  if (semantic && semanticTable === undefined) {
    throw new RangeError('semantic scoring needs an embedding table');
  }
  const ordered = [...cases].sort((left, right) => left.id.localeCompare(right.id));
  const rows: Llms4olCaseReport[] = [];
  let unpredicted = 0;
  let predictedTriples = 0;
  let referenceTriples = 0;
  let matchedTriples = 0;
  let edgeF1 = 0;
  let neighborhood = 0;
  let taxonomy = 0;
  let graph = 0;
  const totals: Record<Llms4olRelationGroup, { predicted: number; reference: number; tp: number }> =
    {
      'term-typing': { predicted: 0, reference: 0, tp: 0 },
      taxonomy: { predicted: 0, reference: 0, tp: 0 },
      'non-taxonomic': { predicted: 0, reference: 0, tp: 0 },
    };
  for (const one of ordered) {
    const prediction = predictions.get(one.id);
    const missingPrediction = prediction === undefined;
    if (missingPrediction) unpredicted += 1;
    let score: Llms4olCaseScore;
    if (semantic) {
      score = scoreLlms4olCaseSemantic(
        one.gold,
        prediction ?? [],
        semanticTable!,
        options.semanticThreshold,
      );
    } else if (family === 'fuzzy') {
      score = scoreLlms4olCaseFuzzy(one.gold, prediction ?? [], options.fuzzyThreshold);
    } else {
      score = scoreLlms4olCase(one.gold, prediction ?? []);
    }
    rows.push(Object.freeze({ id: one.id, missingPrediction, ...score }));
    predictedTriples += score.predicted;
    referenceTriples += score.reference;
    matchedTriples += score.tp;
    edgeF1 += score.graph.edgeF1;
    neighborhood += score.graph.neighborhoodSimilarity;
    taxonomy += score.graph.taxonomySimilarity;
    graph += score.graph.graphSimilarity;
    for (const group of ['term-typing', 'taxonomy', 'non-taxonomic'] as const) {
      totals[group].predicted += score.groups[group].predicted;
      totals[group].reference += score.groups[group].reference;
      totals[group].tp += score.groups[group].tp;
    }
  }
  const count = ordered.length;
  const mean = (sum: number): number => (count === 0 ? 0 : sum / count);
  const micro: Record<Llms4olRelationGroup, Llms4olGroupScore> = {
    'term-typing': scoreFromCounts(
      totals['term-typing'].predicted,
      totals['term-typing'].reference,
      totals['term-typing'].tp,
    ),
    taxonomy: scoreFromCounts(
      totals.taxonomy.predicted,
      totals.taxonomy.reference,
      totals.taxonomy.tp,
    ),
    'non-taxonomic': scoreFromCounts(
      totals['non-taxonomic'].predicted,
      totals['non-taxonomic'].reference,
      totals['non-taxonomic'].tp,
    ),
  };
  return Object.freeze({
    task,
    family,
    cases: Object.freeze(rows),
    totals: Object.freeze({
      cases: count,
      unpredicted,
      predictedTriples,
      referenceTriples,
      matchedTriples,
      macroGraph: Object.freeze({
        edgeF1: mean(edgeF1),
        neighborhoodSimilarity: mean(neighborhood),
        taxonomySimilarity: mean(taxonomy),
        graphSimilarity: mean(graph),
      }),
      microGroups: Object.freeze(micro),
    }),
  });
}
