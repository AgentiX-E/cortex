/**
 * The MemoryAgentBench FactConsolidation instrument (L4): deterministic consolidation over a
 * numbered fact pool.
 *
 * ## What this measures
 *
 * MemoryAgentBench (`arXiv:2507.05257`) Conflict_Resolution FactConsolidation supplies a pool of
 * numbered facts where a larger serial number is newer, and questions whose gold answer is the
 * value carried by the newest fact for the asked relation chain. A reader that ignores recency
 * cannot answer the conflict; a deterministic reader that parses facts, resolves each
 * `(subject, relation)` key to its newest fact and walks the relation chain can. This module is
 * that reader as pure functions: the instrument is the fixed aggregation rule, so a model is not
 * in the measured path and the run costs nothing.
 *
 * Two consolidations are scored on the same rows. `newest` keeps the largest serial per key and is
 * the mechanism under test; `oldest` keeps the smallest serial and is the control that proves the
 * instrument reads recency rather than only surface matching. The difference between them is the
 * consolidation signal the layer exists to report.
 *
 * ## Why the parser is template-based and not a model call
 *
 * The benchmark's fact pool is generated from a finite set of relation templates, and the question
 * surface forms compose those relations into chains. A template lexicon turns both into
 * `(subject, relation, object)` and relation sequences deterministically, which is the point: the
 * instrument has no model variance, no token cost, and a failure is a parsing failure that can be
 * inspected by question. It is an instrument, not a product capability; the product's reader is
 * measured elsewhere.
 */

/** One fact parsed from the numbered pool. */
export type MabFact = {
  readonly serial: number;
  readonly subject: string;
  readonly relation: string;
  readonly object: string;
};

/** One benchmark row: a context pool and its parallel question/answer arrays. */
export type MabRow = {
  readonly source: string;
  readonly context: string;
  readonly questions: readonly string[];
  readonly answers: readonly (readonly string[])[];
};

/** Which fact wins when a `(subject, relation)` key repeats. */
export type MabConsolidation = 'newest' | 'oldest';

/** One directed edge of the consolidated fact graph. */
export type MabEdge = {
  readonly relation: string;
  readonly target: string;
};

/** The consolidated table: key lookups and adjacency for relation-chain walks. */
export type MabTable = {
  readonly values: ReadonlyMap<string, string>;
  readonly edges: ReadonlyMap<string, readonly MabEdge[]>;
};

/** Why a question could not be answered. `ok` carries a value; the others name the failing stage. */
export type MabAnswerReason = 'ok' | 'no-entity' | 'no-cue' | 'no-path';

/** One answered question. */
export type MabAnswer = {
  readonly answer: string | null;
  readonly reason: MabAnswerReason;
};

/** Per-row score under one consolidation. */
export type MabRowScore = {
  readonly source: string;
  readonly kind: 'sh' | 'mh';
  readonly total: number;
  readonly exact: number;
  readonly substring: number;
  readonly f1: number;
  readonly parsedFacts: number;
  readonly totalFacts: number;
  readonly noEntity: number;
  readonly noCue: number;
  readonly noPath: number;
};

/** Pooled counts and rates for one group of rows. */
export type MabAggregate = {
  readonly rows: number;
  readonly questions: number;
  readonly exact: number;
  readonly substring: number;
  readonly accuracy: number;
  readonly substringAccuracy: number;
  readonly meanF1: number;
};

/** The instrument report: newest (treatment) and oldest (control), split by single/multi-hop. */
export type MabReport = {
  readonly newest: {
    readonly sh: MabAggregate;
    readonly mh: MabAggregate;
    readonly overall: MabAggregate;
    readonly rows: readonly MabRowScore[];
  };
  readonly oldest: {
    readonly sh: MabAggregate;
    readonly mh: MabAggregate;
    readonly overall: MabAggregate;
  };
};

type FactPattern = {
  readonly pattern: RegExp;
  readonly relation: string | null;
  readonly role?: boolean;
  readonly fixedSubject?: string;
};

/**
 * The fact templates, most specific first.
 *
 * `relation === null` with `role: true` reads `The <role> of <entity> is <value>` and keeps the
 * normalized role as the relation; `fixedSubject` reads `The <role> is <value>` for world-level
 * roles such as `The pope is ...`.
 */
const FACT_PATTERNS: readonly FactPattern[] = [
  { pattern: /^(.+?) was born in the city of (.+)\.$/, relation: 'birth_city' },
  { pattern: /^(.+?) died in the city of (.+)\.$/, relation: 'death_city' },
  { pattern: /^(.+?) plays the position of (.+)\.$/, relation: 'position' },
  { pattern: /^(.+?) is located in the continent of (.+)\.$/, relation: 'continent' },
  { pattern: /^(.+?) worked in the city of (.+)\.$/, relation: 'work_city' },
  { pattern: /^(.+?) is married to (.+)\.$/, relation: 'spouse' },
  { pattern: /^The univeristy where (.+?) was educated is (.+)\.$/, relation: 'educated_at' },
  { pattern: /^(.+?) was founded by (.+)\.$/, relation: 'founded_by' },
  { pattern: /^(.+?) was founded in the city of (.+)\.$/, relation: 'founded_city' },
  { pattern: /^(.+?) is associated with the sport of (.+)\.$/, relation: 'sport' },
  { pattern: /^(.+?) is a citizen of (.+)\.$/, relation: 'citizenship' },
  { pattern: /^(.+?) was performed by (.+)\.$/, relation: 'performed_by' },
  { pattern: /^(.+?) is affiliated with the religion of (.+)\.$/, relation: 'religion' },
  { pattern: /^The type of music that (.+?) plays is (.+)\.$/, relation: 'music_genre' },
  { pattern: /^The origianl broadcaster of (.+?) is (.+)\.$/, relation: 'broadcaster' },
  { pattern: /^The original broadcaster of (.+?) is (.+)\.$/, relation: 'broadcaster' },
  { pattern: /^The original language of (.+?) is (.+)\.$/, relation: 'language' },
  { pattern: /^The official language of (.+?) is (.+)\.$/, relation: 'official_language' },
  {
    pattern: /^The name of the current head of state in (.+?) is (.+)\.$/,
    relation: 'head_of_state',
  },
  {
    pattern: /^The name of the current head of the (.+?) government is (.+)\.$/,
    relation: 'head_of_government',
  },
  { pattern: /^The company that produced (.+?) is (.+)\.$/, relation: 'produced_by' },
  { pattern: /^(.+?) was created in the country of (.+)\.$/, relation: 'created_in_country' },
  { pattern: /^(.+?) was developed by (.+)\.$/, relation: 'developed_by' },
  { pattern: /^(.+?) was created by (.+)\.$/, relation: 'created_by' },
  { pattern: /^(.+?) speaks the language of (.+)\.$/, relation: 'speaks_language' },
  { pattern: /^(.+?) works in the field of (.+)\.$/, relation: 'field' },
  { pattern: /^(.+?) is famous for (.+)\.$/, relation: 'famous_for' },
  { pattern: /^(.+?)'s child is (.+)\.$/, relation: 'child' },
  { pattern: /^(.+?) is employed by (.+)\.$/, relation: 'employer' },
  { pattern: /^(.+?) was written in the language of (.+)\.$/, relation: 'written_in_language' },
  {
    pattern: /^The headquarters of (.+?) is located in the city of (.+)\.$/,
    relation: 'headquarters_city',
  },
  { pattern: /^The capital of (.+?) is (.+)\.$/, relation: 'capital' },
  { pattern: /^The author of (.+?) is (.+)\.$/, relation: 'author' },
  { pattern: /^The chief executive officer of (.+?) is (.+)\.$/, relation: 'ceo' },
  { pattern: /^The chairperson of (.+?) is (.+)\.$/, relation: 'chairperson' },
  { pattern: /^The director of (.+?) is (.+)\.$/, relation: 'director' },
  { pattern: /^The head coach of (.+?) is (.+)\.$/, relation: 'head_coach' },
  { pattern: /^The (.+?) of (.+?) is (.+)\.$/, relation: null, role: true },
  { pattern: /^The (.+?) is (.+)\.$/, relation: null, fixedSubject: '__world__' },
];

/** The question cue lexicon: surface phrase, canonical relation, and specificity weight. */
const CUE_RULES: readonly {
  readonly pattern: string;
  readonly relation: string;
  readonly weight: number;
}[] = [
  { pattern: 'country of citizenship', relation: 'citizenship', weight: 3 },
  { pattern: 'citizenship', relation: 'citizenship', weight: 2 },
  { pattern: 'citizen', relation: 'citizenship', weight: 2 },
  { pattern: 'associated with the sport', relation: 'sport', weight: 3 },
  { pattern: 'sport', relation: 'sport', weight: 2 },
  { pattern: 'associated with', relation: 'sport', weight: 1 },
  { pattern: 'affiliated with', relation: 'religion', weight: 2 },
  { pattern: 'religion', relation: 'religion', weight: 2 },
  { pattern: 'religious affiliation', relation: 'religion', weight: 2 },
  { pattern: 'faith', relation: 'religion', weight: 2 },
  { pattern: 'created in the country', relation: 'created_in_country', weight: 3 },
  { pattern: 'country of origin', relation: 'created_in_country', weight: 3 },
  { pattern: 'country where', relation: 'created_in_country', weight: 1 },
  { pattern: 'birthplace', relation: 'created_in_country', weight: 2 },
  { pattern: 'originate', relation: 'created_in_country', weight: 2 },
  { pattern: 'origin', relation: 'created_in_country', weight: 2 },
  { pattern: 'comes from', relation: 'created_in_country', weight: 2 },
  { pattern: 'come from', relation: 'created_in_country', weight: 2 },
  { pattern: 'belongs to', relation: 'created_in_country', weight: 2 },
  { pattern: 'belong to', relation: 'created_in_country', weight: 2 },
  { pattern: 'pass away', relation: 'death_city', weight: 3 },
  { pattern: 'passed away', relation: 'death_city', weight: 3 },
  { pattern: 'place of death', relation: 'death_city', weight: 3 },
  { pattern: 'breathe their last', relation: 'death_city', weight: 3 },
  { pattern: 'die in', relation: 'death_city', weight: 2 },
  { pattern: 'died in', relation: 'death_city', weight: 2 },
  { pattern: 'death', relation: 'death_city', weight: 1 },
  { pattern: 'position', relation: 'position', weight: 2 },
  { pattern: 'continent', relation: 'continent', weight: 2 },
  { pattern: 'located in', relation: 'continent', weight: 1 },
  { pattern: 'headquarter', relation: 'headquarters_city', weight: 2 },
  { pattern: 'capital', relation: 'capital', weight: 2 },
  { pattern: 'famous for', relation: 'famous_for', weight: 2 },
  { pattern: 'known for', relation: 'famous_for', weight: 1 },
  { pattern: 'married to', relation: 'spouse', weight: 2 },
  { pattern: 'spouse', relation: 'spouse', weight: 2 },
  { pattern: 'partner', relation: 'spouse', weight: 2 },
  { pattern: 'child', relation: 'child', weight: 2 },
  { pattern: 'employer', relation: 'employer', weight: 2 },
  { pattern: 'employed by', relation: 'employer', weight: 2 },
  { pattern: 'work in the field', relation: 'field', weight: 3 },
  { pattern: 'work location', relation: 'work_city', weight: 3 },
  { pattern: 'works in', relation: 'field', weight: 1 },
  { pattern: 'work does', relation: 'field', weight: 1 },
  { pattern: 'field', relation: 'field', weight: 1 },
  { pattern: 'educated', relation: 'educated_at', weight: 2 },
  { pattern: 'university', relation: 'educated_at', weight: 1 },
  { pattern: 'educational institution', relation: 'educated_at', weight: 2 },
  { pattern: 'founded', relation: 'founded_by', weight: 2 },
  { pattern: 'founder', relation: 'founded_by', weight: 2 },
  { pattern: 'created by', relation: 'created_by', weight: 2 },
  { pattern: 'creator', relation: 'created_by', weight: 2 },
  { pattern: 'developed by', relation: 'developed_by', weight: 2 },
  { pattern: 'developer', relation: 'developed_by', weight: 2 },
  { pattern: 'manufacturer', relation: 'produced_by', weight: 2 },
  { pattern: 'produced by', relation: 'produced_by', weight: 2 },
  { pattern: 'performed by', relation: 'performed_by', weight: 2 },
  { pattern: 'performer', relation: 'performed_by', weight: 2 },
  { pattern: 'broadcaster', relation: 'broadcaster', weight: 2 },
  { pattern: 'original language', relation: 'language', weight: 3 },
  { pattern: 'official language', relation: 'official_language', weight: 3 },
  { pattern: 'official documents', relation: 'official_language', weight: 2 },
  { pattern: 'speak', relation: 'speaks_language', weight: 2 },
  { pattern: 'language', relation: 'language', weight: 1 },
  { pattern: 'head of state', relation: 'head_of_state', weight: 3 },
  { pattern: 'chief of state', relation: 'head_of_state', weight: 3 },
  { pattern: 'head of government', relation: 'head_of_government', weight: 3 },
  { pattern: 'chief executive', relation: 'ceo', weight: 2 },
  { pattern: 'chief executive officer', relation: 'ceo', weight: 3 },
  { pattern: 'ceo', relation: 'ceo', weight: 2 },
  { pattern: 'chairperson', relation: 'chairperson', weight: 2 },
  { pattern: 'director', relation: 'director', weight: 2 },
  { pattern: 'head coach', relation: 'head_coach', weight: 2 },
  { pattern: 'born', relation: 'birth_city', weight: 2 },
  { pattern: 'birth', relation: 'birth_city', weight: 1 },
  { pattern: 'author', relation: 'author', weight: 2 },
  { pattern: 'written by', relation: 'author', weight: 1 },
  { pattern: 'type of music', relation: 'music_genre', weight: 3 },
  { pattern: 'kind of music', relation: 'music_genre', weight: 3 },
  { pattern: 'music', relation: 'music_genre', weight: 1 },
  { pattern: 'genre', relation: 'music_genre', weight: 2 },
];

/** One cue occurrence found in a question. */
type Cue = {
  readonly start: number;
  readonly end: number;
  readonly relation: string;
  readonly weight: number;
};

/** One entity mention found in a question. */
type EntityMention = {
  readonly start: number;
  readonly end: number;
  readonly text: string;
};

const MAX_PATH_DEPTH = 3;
const MAX_PATHS = 80;

function keyOf(subject: string, relation: string): string {
  return `${subject}\u0000${relation}`;
}

function normalizeRole(role: string): string {
  return role.toLowerCase().replace(/\s+/g, '_');
}

/** Parse a numbered fact pool. Unmatched sentences are skipped and counted in `totalFacts`. */
export function parseMabFacts(context: string): { facts: MabFact[]; totalFacts: number } {
  const facts: MabFact[] = [];
  let totalFacts = 0;
  for (const rawLine of context.split('\n')) {
    const line = rawLine.trim();
    const numbered = /^(\d+)\.\s*(.*)$/.exec(line);
    if (numbered === null) continue;
    totalFacts += 1;
    const serial = Number(numbered[1]);
    const text = numbered[2] as string;
    for (const entry of FACT_PATTERNS) {
      const match = entry.pattern.exec(text);
      if (match === null) continue;
      if (entry.fixedSubject !== undefined) {
        facts.push({
          serial,
          subject: entry.fixedSubject,
          relation: normalizeRole(match[1] as string),
          object: match[2] as string,
        });
      } else if (entry.role === true) {
        facts.push({
          serial,
          subject: match[2] as string,
          relation: normalizeRole(match[1] as string),
          object: match[3] as string,
        });
      } else {
        facts.push({
          serial,
          subject: match[1] as string,
          relation: entry.relation as string,
          object: match[2] as string,
        });
      }
      break;
    }
  }
  return { facts, totalFacts };
}

/**
 * Consolidate repeated `(subject, relation)` keys by serial order and build the directed graph.
 *
 * `spouse` is symmetric: a fact `A is married to B` contributes both `A -spouse-> B` and
 * `B -spouse-> A`, because the benchmark's questions ask the relation from either side.
 */
export function consolidateMabFacts(
  facts: readonly MabFact[],
  strategy: MabConsolidation,
): MabTable {
  const winners = new Map<string, MabFact>();
  for (const fact of facts) {
    const key = keyOf(fact.subject, fact.relation);
    const current = winners.get(key);
    if (
      current === undefined ||
      (strategy === 'newest' ? fact.serial > current.serial : fact.serial < current.serial)
    ) {
      winners.set(key, fact);
    }
  }
  const values = new Map<string, string>();
  const edges = new Map<string, MabEdge[]>();
  const pushEdge = (from: string, relation: string, target: string): void => {
    const list = edges.get(from);
    if (list === undefined) {
      edges.set(from, [{ relation, target }]);
    } else {
      list.push({ relation, target });
    }
  };
  for (const fact of winners.values()) {
    values.set(keyOf(fact.subject, fact.relation), fact.object);
    pushEdge(fact.subject, fact.relation, fact.object);
    if (fact.relation === 'spouse') pushEdge(fact.object, 'spouse', fact.subject);
  }
  return { values, edges };
}

/** Find non-overlapping cue occurrences, preferring longer phrases, then question order. */
export function findMabCues(question: string): readonly Cue[] {
  const lowered = question.toLowerCase();
  const all: Cue[] = [];
  for (const rule of CUE_RULES) {
    let index = lowered.indexOf(rule.pattern);
    while (index !== -1) {
      all.push({
        start: index,
        end: index + rule.pattern.length,
        relation: rule.relation,
        weight: rule.weight,
      });
      index = lowered.indexOf(rule.pattern, index + 1);
    }
  }
  all.sort(
    (left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start,
  );
  const chosen: Cue[] = [];
  for (const cue of all) {
    if (chosen.every((other) => cue.end <= other.start || cue.start >= other.end)) chosen.push(cue);
  }
  chosen.sort((left, right) => left.start - right.start);
  return chosen;
}

/** Find non-overlapping entity mentions, preferring longer names, then question order. */
export function findMabEntities(
  question: string,
  entities: readonly string[],
): readonly EntityMention[] {
  const lowered = question.toLowerCase();
  const all: EntityMention[] = [];
  for (const entity of entities) {
    const needle = entity.toLowerCase();
    if (needle.length < 3) continue;
    let index = lowered.indexOf(needle);
    while (index !== -1) {
      all.push({ start: index, end: index + needle.length, text: entity });
      index = lowered.indexOf(needle, index + 1);
    }
  }
  all.sort(
    (left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start,
  );
  const chosen: EntityMention[] = [];
  for (const mention of all) {
    if (chosen.every((other) => mention.end <= other.start || mention.start >= other.end)) {
      chosen.push(mention);
    }
  }
  chosen.sort((left, right) => left.start - right.start);
  return chosen;
}

function pathsFrom(
  start: string,
  edges: ReadonlyMap<string, readonly MabEdge[]>,
): readonly { readonly end: string; readonly path: readonly string[] }[] {
  const results: { end: string; path: string[] }[] = [];
  const visit = (node: string, path: string[]): void => {
    if (results.length >= MAX_PATHS) return;
    if (path.length > 0) results.push({ end: node, path: [...path] });
    if (path.length === MAX_PATH_DEPTH) return;
    for (const edge of edges.get(node) ?? []) {
      // A relation chain never uses the same relation twice: repeating a functional relation can
      // only cycle back through symmetric edges (`spouse`) and inflate the score of a shorter path.
      if (path.includes(edge.relation)) continue;
      visit(edge.target, [...path, edge.relation]);
    }
  };
  visit(start, []);
  return results;
}

/** Answer one question by walking the highest-scoring relation chain from an entity mention. */
export function answerMabQuestion(
  question: string,
  table: MabTable,
  entities: readonly string[],
): MabAnswer {
  const mentions = findMabEntities(question, entities);
  if (mentions.length === 0) return { answer: null, reason: 'no-entity' };
  const cues = findMabCues(question);
  if (cues.length === 0) return { answer: null, reason: 'no-cue' };
  const weights = new Map<string, number>();
  for (const cue of cues) {
    const current = weights.get(cue.relation) ?? 0;
    if (cue.weight > current) weights.set(cue.relation, cue.weight);
  }
  let bestScore = 0;
  let bestAnswer: string | null = null;
  for (const mention of mentions.slice(-2)) {
    for (const candidate of pathsFrom(mention.text, table.edges)) {
      let score = 0;
      for (const relation of candidate.path) {
        const weight = weights.get(relation);
        score += weight === undefined ? -0.5 : 3 * weight;
      }
      const used = new Set(candidate.path);
      for (const [relation, weight] of weights) {
        if (!used.has(relation)) score -= weight;
      }
      if (score > bestScore) {
        bestScore = score;
        bestAnswer = candidate.end;
      }
    }
  }
  if (bestAnswer === null) return { answer: null, reason: 'no-path' };
  return { answer: bestAnswer, reason: 'ok' };
}

/** Official MemoryAgentBench answer normalization. */
export function normalizeMabAnswer(text: string): string {
  const lowered = text.toLowerCase();
  const stripped = lowered.replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, '');
  return stripped
    .replace(/\b(a|an|the)\b/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .join(' ');
}

/** Official exact match after normalization. */
export function mabExactMatch(prediction: string, gold: string): boolean {
  return normalizeMabAnswer(prediction) === normalizeMabAnswer(gold);
}

/** Official substring match: normalized gold inside normalized prediction. */
export function mabSubstringMatch(prediction: string, gold: string): boolean {
  return normalizeMabAnswer(prediction).includes(normalizeMabAnswer(gold));
}

function tokenCounts(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Official token-F1 between prediction and gold. */
export function mabF1(prediction: string, gold: string): number {
  const normalizedPrediction = normalizeMabAnswer(prediction);
  const normalizedGold = normalizeMabAnswer(gold);
  const special = new Set(['yes', 'no', 'noanswer']);
  if (
    (special.has(normalizedPrediction) || special.has(normalizedGold)) &&
    normalizedPrediction !== normalizedGold
  ) {
    return 0;
  }
  const predictionTokens = normalizedPrediction.split(' ').filter((token) => token.length > 0);
  const goldTokens = normalizedGold.split(' ').filter((token) => token.length > 0);
  const predictionCounts = tokenCounts(predictionTokens);
  const goldCounts = tokenCounts(goldTokens);
  let common = 0;
  for (const [token, count] of predictionCounts) {
    common += Math.min(count, goldCounts.get(token) ?? 0);
  }
  if (common === 0) return 0;
  const precision = common / predictionTokens.length;
  const recall = common / goldTokens.length;
  return (2 * precision * recall) / (precision + recall);
}

/** Score one row under one consolidation. */
export function scoreMabRow(row: MabRow, strategy: MabConsolidation): MabRowScore {
  const { facts, totalFacts } = parseMabFacts(row.context);
  const table = consolidateMabFacts(facts, strategy);
  const entitySet = new Set<string>();
  for (const fact of facts) {
    entitySet.add(fact.subject);
    entitySet.add(fact.object);
  }
  const entities = [...entitySet].sort((left, right) => right.length - left.length);
  let exact = 0;
  let substring = 0;
  let f1Sum = 0;
  let noEntity = 0;
  let noCue = 0;
  let noPath = 0;
  for (let index = 0; index < row.questions.length; index += 1) {
    const question = row.questions[index] as string;
    const gold = (row.answers[index] as readonly string[] | undefined)?.[0] ?? '';
    const result = answerMabQuestion(question, table, entities);
    if (result.reason === 'no-entity') noEntity += 1;
    if (result.reason === 'no-cue') noCue += 1;
    if (result.reason === 'no-path') noPath += 1;
    if (result.answer === null) continue;
    if (mabExactMatch(result.answer, gold)) exact += 1;
    if (mabSubstringMatch(result.answer, gold)) substring += 1;
    f1Sum += mabF1(result.answer, gold);
  }
  const total = row.questions.length;
  return {
    source: row.source,
    kind: row.source.includes('_sh_') ? 'sh' : 'mh',
    total,
    exact,
    substring,
    f1: total === 0 ? 0 : f1Sum / total,
    parsedFacts: facts.length,
    totalFacts,
    noEntity,
    noCue,
    noPath,
  };
}

function aggregate(rows: readonly MabRowScore[]): MabAggregate {
  let questions = 0;
  let exact = 0;
  let substring = 0;
  let f1Sum = 0;
  for (const row of rows) {
    questions += row.total;
    exact += row.exact;
    substring += row.substring;
    f1Sum += row.f1 * row.total;
  }
  return {
    rows: rows.length,
    questions,
    exact,
    substring,
    accuracy: questions === 0 ? 0 : exact / questions,
    substringAccuracy: questions === 0 ? 0 : substring / questions,
    meanF1: questions === 0 ? 0 : f1Sum / questions,
  };
}

/** Score the full dataset under both consolidations and split the headline by hop count. */
export function scoreMabDataset(rows: readonly MabRow[]): MabReport {
  const newestRows = rows.map((row) => scoreMabRow(row, 'newest'));
  const oldestRows = rows.map((row) => scoreMabRow(row, 'oldest'));
  const newestSh = newestRows.filter((row) => row.kind === 'sh');
  const newestMh = newestRows.filter((row) => row.kind === 'mh');
  const oldestSh = oldestRows.filter((row) => row.kind === 'sh');
  const oldestMh = oldestRows.filter((row) => row.kind === 'mh');
  return {
    newest: {
      sh: aggregate(newestSh),
      mh: aggregate(newestMh),
      overall: aggregate(newestRows),
      rows: newestRows,
    },
    oldest: {
      sh: aggregate(oldestSh),
      mh: aggregate(oldestMh),
      overall: aggregate(oldestRows),
    },
  };
}
