/**
 * The knowledge graph channel: typed facts and the links a connective licenses, read off the
 * sentences the product already holds.
 *
 * ## What this closes, and what it deliberately does not claim
 *
 * The knowledge layer (`frame` -> typed `fact` -> licensed `edge` -> `unit`) had no producer for an
 * arbitrary stored sentence. The only product path that built a `KnowledgeFact` was
 * `semantic-facts.ts`, and it builds one only for a substitution `supersede.ts` has already
 * authorised. That is the gap the competitor table records as the graph channel: HippoRAG 2
 * (arXiv:2502.14802) and the PPR family need a typed graph before they can walk one, and the design
 * note (technical design §22.95.4) refuses any such retrieval channel until an AR/CR paired delta
 * is shown. This module closes the **producer** half with zero model calls; the retrieval channel
 * stays unregistered until a paired reading prices it.
 *
 * ## Why a table and not an extractor
 *
 * A model call per statement is an unpriced LLM step in a read path, and the campaign has already
 * measured what rewriting a sentence costs (-19.62 points). So the frame stays the sentence itself:
 * the fact text is never rewritten, a split only cuts at a connective the marker table names, and
 * every span is recomputed by `locate` / `extractedSpan` rather than reported. `buildKnowledgeUnit`
 * then validates the result in `strict` mode -- the marker must license the edge type, the evidence
 * span must cover the marker, every fact must be grounded in the frame -- and a statement the gates
 * refuse returns `null` instead of a unit that is half true.
 *
 * ## The readings this table can be wrong about, stated where they are made
 *
 * - **One connective per sentence.** The leftmost marker in the sentence is the split; any further
 *   connective stays inside the clause it falls in and is discharged by `foldedInto`, so it
 *   licenses no edge. A sentence with two relations keeps the first only.
 * - **A clause is at least two words.** `used to`, `no longer` and `anymore` are phrasal tense cues
 *   inside one clause, not joiners: the side they leave has fewer than two words and the sentence
 *   stays one fact.
 * - **A leading connective takes its clause from the comma.** "If it rains, we stay in" opens with
 *   the marker, so the clause it introduces is the text before the first comma.
 * - **Direction is per token, not per class.** `because` introduces the cause, `so` introduces the
 *   effect; both are causal, and a class-level default would reverse one of them. The override table
 *   is the whole list of tokens whose orientation or type differs from their class default.
 * - **Type and polarity are readings, recorded as content.** They decide nothing here: no gate
 *   refuses publication on a type (`taxonomy.ts`), and polarity is a negation count rather than a
 *   scope parse -- `grounding.ts` already records that a count is not a position.
 */

import {
  buildKnowledgeUnit,
  deriveAssumptions,
  edgeId,
  extractedSpan,
  inferTemporality,
  locate,
  modalityOf,
  relationMarkers,
  type EdgeType,
  type FactType,
  type KnowledgeEdge,
  type KnowledgeFact,
  type KnowledgeFrame,
  type KnowledgeUnit,
  type Polarity,
  type RelationKind,
  type RelationMarker,
} from '@agentix-e/cortex-core';

/**
 * One stored sentence, as much as the graph reads from a record.
 *
 * `at` is when the record carrying the sentence was admitted (the write path's `admittedAt`), not
 * when the statement was true. The store holds no other instant, so the fact's own `at` stays
 * absent and `deriveAssumptions` opens a `time-anchor` against the frame rather than dating a
 * claim the sentence never dated.
 */
type KnowledgeStatement = {
  readonly id: string;
  readonly text: string;
  readonly at?: number;
};

/** The units read off a boundary's records, and every edge inside them. */
export type KnowledgeGraph = {
  readonly units: readonly KnowledgeUnit[];
  readonly edges: readonly KnowledgeEdge[];
};

/** Which end of the link the clause a connective introduces becomes. */
type MarkerClause = 'from' | 'to';

type Connector = {
  readonly type: EdgeType;
  readonly markerClause: MarkerClause;
};

/**
 * The default orientation per marker class.
 *
 * A connective introduces the clause on its right (`B because A` and `A so B` both introduce what
 * follows the token); the class default says whether that introduced clause becomes the link's
 * `from` end or its `to` end.
 */
const CLASS_CONNECTORS: Readonly<Record<RelationKind, Connector>> = {
  causal: { type: 'causes', markerClause: 'to' },
  temporal: { type: 'before', markerClause: 'to' },
  conditional: { type: 'condition', markerClause: 'from' },
  contrast: { type: 'contrast', markerClause: 'to' },
};

/**
 * Tokens whose orientation or edge type is not their class default.
 *
 * `because` introduces the cause while `so` introduces the effect; `after` introduces the earlier
 * clause, which is the `to` end of an `after` link; `when` / `while` / `during` introduce the
 * interval the other clause happens in; `so that` introduces what the first clause enabled rather
 * than what it caused.
 */
const TOKEN_CONNECTORS: Readonly<Record<string, Connector>> = {
  because: { type: 'causes', markerClause: 'from' },
  since: { type: 'causes', markerClause: 'from' },
  'due to': { type: 'causes', markerClause: 'from' },
  'thanks to': { type: 'causes', markerClause: 'from' },
  'so that': { type: 'enables', markerClause: 'to' },
  after: { type: 'after', markerClause: 'to' },
  when: { type: 'during', markerClause: 'to' },
  while: { type: 'during', markerClause: 'to' },
  during: { type: 'during', markerClause: 'to' },
};

/**
 * The lexical cues that name a type, checked in order.
 *
 * Each entry is a word or phrase, not a pattern: a table can only ever say "this token is here",
 * which is a fact, and the fallback for a sentence with no cue is the temporality reading rather
 * than a guess from shape. Types this table cannot see -- `attribute`, `evaluation`, `relation` --
 * are produced only by a model proposer; a lexical reader has no evidence for them.
 */
const TYPE_CUES: readonly { readonly type: FactType; readonly cues: readonly string[] }[] = [
  { type: 'decision', cues: ['decided', 'chose', 'chosen', 'picked', 'opted', 'settled on'] },
  {
    type: 'preference',
    cues: ['prefer', 'favorite', 'favourite', 'like', 'love', 'enjoy', 'hate', 'dislike'],
  },
  {
    type: 'constraint',
    cues: ['must', 'have to', 'has to', 'should', 'need to', 'required', 'deadline'],
  },
];

/** Negation words and the `n't` clitic. A count, matching `grounding.ts`, not a scope parse. */
const NEGATION =
  /\b(?:not|no|never|none|nothing|nobody|nowhere|neither|nor|cannot)\b|\b[a-z]+n't\b/i;

/** One word, for clause length: the same shape `frame.ts` counts. */
const WORD = /[A-Za-z0-9][A-Za-z0-9'’-]*/g;

/** Words, padded and folded, so a cue test matches a word and not a substring of one. */
function paddedWords(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(/\s+/g, ' ')} `;
}

/** How many words a clause has. */
function wordCount(text: string): number {
  return [...text.matchAll(WORD)].length;
}

/** The type a lexical reading gives a statement: cue first, temporality second, `state` last. */
function typeOf(text: string): FactType {
  const padded = paddedWords(text);
  for (const rule of TYPE_CUES) {
    if (rule.cues.some((cue) => padded.includes(` ${cue} `))) return rule.type;
  }
  const { futurity } = inferTemporality(text);
  if (futurity === 'future') return 'goal';
  if (futurity === 'past') return 'event';
  return 'state';
}

/** Asserted or negated, from the negation cues the sentence contains. */
function polarityOf(text: string): Polarity {
  return NEGATION.test(text) ? 'negated' : 'positive';
}

/** A clause is at least two words; a one-word side is a phrasal cue, not a second clause. */
function clauseLike(text: string): boolean {
  return wordCount(text) >= 2;
}

/** The two clauses one connective joins, and which of them the connective introduces. */
type Split = {
  /** Reading order: `pieces[0]` is the earlier text. */
  readonly pieces: readonly [string, string];
  /** `1` when the marker sits between the clauses, `0` when it opens the sentence. */
  readonly introduced: 0 | 1;
  readonly marker: RelationMarker;
};

/**
 * The two clauses one connective joins, or `null` when the sentence does not split at it.
 *
 * Inline: the text left and right of the marker. Leading: the marker opens the sentence, so the
 * clause it introduces is the text before the first comma in what follows. Everything else -- a
 * phrasal marker inside one clause, a one-word side, a leading marker with no comma -- is `null`,
 * and the sentence stays one fact with the marker folded into it.
 */
function clausesOf(text: string, marker: RelationMarker): Split | null {
  const left = text.slice(0, marker.start).trim();
  const right = text.slice(marker.end).trim();
  if (clauseLike(left) && clauseLike(right)) {
    return { pieces: [left, right], introduced: 1, marker };
  }
  if (!/[A-Za-z0-9]/.test(left)) {
    const comma = right.indexOf(',');
    if (comma >= 0) {
      const introduced = right.slice(0, comma).trim();
      const other = right.slice(comma + 1).trim();
      if (clauseLike(introduced) && clauseLike(other)) {
        return { pieces: [introduced, other], introduced: 0, marker };
      }
    }
  }
  return null;
}

/**
 * One typed statement bound to the frame it was read from.
 *
 * `sourceSpan` is computed from the two strings by `locate`, never reported; temporality is
 * inferred by `inferTemporality` and projected into `modality` by `modalityOf`; the ledger is
 * derived by `deriveAssumptions`. Nothing here is a judgement a model made or a constant invented.
 */
function factOf(args: {
  readonly id: string;
  readonly frame: KnowledgeFrame;
  readonly text: string;
}): KnowledgeFact {
  const { futurity, certainty } = inferTemporality(args.text);
  const fact: KnowledgeFact = {
    id: args.id,
    frameId: args.frame.id,
    text: args.text,
    type: typeOf(args.text),
    polarity: polarityOf(args.text),
    modality: modalityOf(futurity, certainty),
    sourceSpan: locate(args.text, args.frame.text),
    references: [],
    futurity,
    certainty,
  };
  return { ...fact, assumptions: deriveAssumptions(fact, args.frame) };
}

/**
 * The unit one stored sentence reads as, or `null` when the gates refuse it.
 *
 * A sentence with no usable connective is one fact over the whole sentence. A sentence whose
 * leftmost connective joins two clauses is two facts and one licensed edge. Anything the strict
 * unit gate refuses -- a blank sentence, an unlicensed pair, a span that misses the marker --
 * returns `null` rather than a unit a caller would read as knowledge. Ids are derived from the
 * statement id, so the same record read twice is the same facts.
 */
function knowledgeUnitOf(statement: KnowledgeStatement): KnowledgeUnit | null {
  const frame: KnowledgeFrame = {
    id: `kg:${statement.id}`,
    text: statement.text,
    ...(statement.at === undefined ? {} : { at: statement.at }),
  };
  const markers = relationMarkers(frame.text);
  const split = markers.length === 0 ? null : clausesOf(frame.text, markers[0]!);
  const facts: KnowledgeFact[] = [];
  const edges: KnowledgeEdge[] = [];
  if (split === null) {
    facts.push(factOf({ id: `${statement.id}:a`, frame, text: frame.text }));
  } else {
    const [first, second] = split.pieces;
    const firstFact = factOf({ id: `${statement.id}:a`, frame, text: first });
    const secondFact = factOf({ id: `${statement.id}:b`, frame, text: second });
    facts.push(firstFact, secondFact);
    const connector = TOKEN_CONNECTORS[split.marker.token] ?? CLASS_CONNECTORS[split.marker.kind];
    const introducedId = split.introduced === 0 ? firstFact.id : secondFact.id;
    const otherId = split.introduced === 0 ? secondFact.id : firstFact.id;
    const from = connector.markerClause === 'from' ? introducedId : otherId;
    const to = connector.markerClause === 'from' ? otherId : introducedId;
    edges.push({
      id: edgeId(connector.type, from, to),
      from,
      to,
      type: connector.type,
      origin: 'extracted',
      marker: split.marker.token,
      evidenceSpan: extractedSpan(firstFact.sourceSpan, secondFact.sourceSpan, {
        start: split.marker.start,
        end: split.marker.end,
      }),
    });
  }
  const built = buildKnowledgeUnit({ frame, facts, edges, policy: 'strict' });
  return built.ok ? built.unit : null;
}

/** One stored row read as a statement, or `null` when the row carries no id or no sentence. */
function statementOf(value: unknown): KnowledgeStatement | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.text !== 'string') return null;
  const at =
    typeof row.admittedAt === 'number' && Number.isFinite(row.admittedAt)
      ? row.admittedAt
      : undefined;
  return { id: row.id, text: row.text, ...(at === undefined ? {} : { at }) };
}

/**
 * The graph a boundary's stored rows read as: one unit per record, and every edge inside them.
 *
 * The input is the raw values both stores returned, like `governanceOf`: a value that is not an
 * object with a string id and a string text is skipped, and a row that sits in both stores after a
 * partial promotion is one statement -- the first copy read is kept, so its facts appear once.
 */
export function knowledgeGraphOf(values: readonly unknown[]): KnowledgeGraph {
  const units: KnowledgeUnit[] = [];
  const edges: KnowledgeEdge[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const statement = statementOf(value);
    if (statement === null || seen.has(statement.id)) continue;
    seen.add(statement.id);
    const unit = knowledgeUnitOf(statement);
    if (unit === null) continue;
    units.push(unit);
    edges.push(...unit.edges);
  }
  return { units, edges };
}
