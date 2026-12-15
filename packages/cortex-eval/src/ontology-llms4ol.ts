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
 * Only the exact-match family is implemented. `fuzzy_match` needs RapidFuzz's Indel ratio and a
 * Hungarian assignment; `semantic_match` needs `nomic-embed-text-v1.5` embeddings. Both are
 * reported elsewhere by the official script and are deliberately not imitated here with a
 * different algorithm that would invite a false comparison.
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

/** The relations the prompt advertises, stated in the user-facing vocabulary of the challenge. */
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

/** Score one case: graph similarity plus its three task-group rows. */
export function scoreLlms4olCase(
  gold: readonly Llms4olTriple[],
  predicted: readonly Llms4olTriple[],
): Llms4olCaseScore {
  const goldRows = gold.map(normaliseTriple);
  const predictedRows = predicted.map(normaliseTriple);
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
    graph: exactGraphSimilarity(goldRows, predictedRows),
    groups: Object.freeze(groups),
    predicted: predictedKeys.size,
    reference: goldKeys.size,
    tp,
  });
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

/** Build the system/user pair for one sample; the context is capped to bound the call's bill. */
export function buildLlms4olPrompt(
  task: Llms4olTask,
  sample: Llms4olSample,
  options: { readonly maxContextChars?: number } = {},
): Llms4olPrompt {
  const cap = options.maxContextChars ?? 6000;
  const context = sample.context.slice(0, cap);
  const list = (items: readonly string[]): string =>
    items.length === 0 ? '(none)' : items.join(' | ');
  const vocabulary = [
    `Types (closed vocabulary): ${list(sample.types)}`,
    `Terms (closed vocabulary): ${list(sample.terms)}`,
  ].join('\n');
  if (task === 'A') {
    return Object.freeze({
      system: SYSTEM_PROMPT_BASE,
      user: [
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
  return Object.freeze({
    system: SYSTEM_PROMPT_BASE,
    user: [
      'Passage:',
      context,
      '',
      vocabulary,
      `Existing ontology triples (do not repeat): ${initial}`,
      '',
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
): Llms4olDatasetReport {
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
    const score = scoreLlms4olCase(one.gold, prediction ?? []);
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
