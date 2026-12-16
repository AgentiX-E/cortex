/**
 * Edges between terms — and the only thing that may justify one: the words the text put between them.
 *
 * ## Why the cue is the evidence
 *
 * A taxonomy edge claims that one term is a kind of another, and a relation edge claims that one term
 * stands in a named relation to another. Neither claim is in the terms themselves. It is in the phrase
 * that joined them: `X such as Y`, `X is a Y`, `X inhibits Y`. So an edge here is produced by exactly
 * one thing — a run of words between two term mentions that equals a cue the caller declared — and the
 * record carries that cue as it appeared, the document, and the span. A reader who doubts the edge
 * re-reads six characters of the corpus. An edge a model proposed has no such span, which is why it is
 * not an edge this module can produce, and why the admission gate re-reads spans instead of trusting
 * them.
 *
 * ## Why single inheritance, and why the first statement wins
 *
 * `Y such as X` and `Y is a Z` are both legal statements about the same term, and a graph that records
 * both parents is a graph no tree-shaped consumer can walk. The policy here is one parent per term:
 * the first edge the corpus states in document order is kept, and a second one is *held* with its
 * reason rather than silently dropped. A held edge is a question a reviewer can answer by removing one
 * of the two sentences; a dropped edge is a fact nobody knows was lost. The cost is stated: the result
 * depends on document order, so the order is the declared documents' identifier order and nothing else.
 *
 * ## Why a cycle is refused rather than tolerated
 *
 * `A such as B` and `B such as A` in two sentences of one paper produce a two-cycle, and a subsumption
 * closure over it never terminates. Detection is a walk up from the parent through the parents already
 * accepted, which is cheap because the graph is a forest by construction. The edge that would close the
 * cycle is held, not the whole hierarchy: one bad sentence does not invalidate the other forty.
 */

import { codePointCompare } from '../terms.js';
import { normaliseSurface, sliceText, segment, type DocumentSet } from './documents.js';

/** Which mention is the subject of a cue: the one on the left, or the one on the right. */
export type EdgeDirection = 'left-to-right' | 'right-to-left';

/** One declared reading of the words between two mentions. */
export type EdgeRule = {
  /** Identifier of the rule, quoted on every edge it produces. */
  readonly id: string;
  /** Whether the edge is a subsumption (kind-of) edge or a named relation. */
  readonly kind: 'subsumption' | 'relation';
  /** The relation the edge asserts. `rdfs:subClassOf` for a subsumption rule. */
  readonly relation: string;
  /** The exact phrases that justify the edge, compared after normalisation. */
  readonly cues: readonly string[];
  /** Which side is the subject. Default `left-to-right`. */
  readonly direction?: EdgeDirection;
  /** Type the subject must carry, for a relation rule. */
  readonly domain?: string;
  /** Type the object must carry, for a relation rule. */
  readonly range?: string;
};

/** Why a rule is not a rule. */
export type EdgeProblemKind =
  | 'empty-id'
  | 'duplicate-id'
  | 'empty-relation'
  | 'empty-cues'
  | 'empty-cue'
  | 'unknown-kind'
  | 'unknown-direction';

/** One problem with the declarations, at the path where the caller can fix it. */
export type EdgeProblem = {
  readonly path: string;
  readonly problem: EdgeProblemKind;
  readonly detail: string;
};

/** One edge, with the cue that justified it and how many sentences said the same thing. */
export type Edge = {
  readonly from: string;
  readonly to: string;
  readonly rule: string;
  readonly relation: string;
  /** The cue as it appeared, normalised: the evidence, in the corpus's own words. */
  readonly cue: string;
  readonly docId: string;
  readonly span: { readonly start: number; readonly end: number };
  /** How many mentions of this edge the corpus contains. One edge, N sentences. */
  readonly count: number;
  /**
   * Absent when a declared cue matched the text between two mentions. `proposal` when a proposal
   * asserted the relation and admission grounded it on the window between two admitted mentions
   * instead of a cue match; such an edge carries that window in `cue` and both mentions in `span`.
   */
  readonly origin?: 'proposal';
};

/** Why an edge the corpus supported is not in the graph. */
export type HeldEdgeReason =
  | 'would-create-cycle'
  | 'second-parent'
  | 'domain-violation'
  | 'range-violation'
  | 'untyped-endpoint';

/** One sentence per reason, which is the definition of the enum. */
export const HELD_EDGE_MEANING: Readonly<Record<HeldEdgeReason, string>> = Object.freeze({
  'would-create-cycle':
    'accepting it would make a term its own ancestor, and a closure over that never terminates',
  'second-parent':
    'the subject already has a parent and the policy is single inheritance, so one of the two sentences is wrong',
  'domain-violation': 'the subject carries a type the rule does not allow as a domain',
  'range-violation': 'the object carries a type the rule does not allow as a range',
  'untyped-endpoint':
    'the rule declares a signature and the term carries no type, so the signature cannot be checked',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const HELD_EDGE_REASONS: readonly HeldEdgeReason[] = Object.freeze(
  Object.keys(HELD_EDGE_MEANING) as HeldEdgeReason[],
);

/** An edge the corpus supported and the policy refused, with the edge it refused. */
export type HeldEdge = {
  readonly edge: Edge;
  readonly reason: HeldEdgeReason;
  readonly detail: string;
};

/** The graph: every term the run saw, the two edge families, and what was held. */
export type TermGraph = {
  readonly nodes: readonly string[];
  readonly subsumption: readonly Edge[];
  readonly relations: readonly Edge[];
  readonly held: readonly HeldEdge[];
};

/** Either the graph, or the rule problems that stopped it. */
export type EdgeReading =
  | { readonly ok: true; readonly graph: TermGraph }
  | { readonly ok: false; readonly problems: readonly EdgeProblem[] };

/** A term as the graph knows it: its key and the type it carries, if any. */
export type Subject = {
  readonly key: string;
  readonly type?: string;
};

const KINDS: readonly string[] = Object.freeze(['subsumption', 'relation']);
const DIRECTIONS: readonly string[] = Object.freeze(['left-to-right', 'right-to-left']);

/**
 * Check the rules before any text is read.
 *
 * A duplicate rule identifier is refused rather than merged because two rules with one id make every
 * edge's provenance ambiguous, and provenance is the whole product of this module.
 */
export function validateRules(rules: readonly EdgeRule[]): readonly EdgeProblem[] {
  const problems: EdgeProblem[] = [];
  const seen = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    const path = `$[${index}]`;
    if (rule.id.trim() === '') {
      problems.push({ path: `${path}.id`, problem: 'empty-id', detail: `${path}.id is blank` });
      continue;
    }
    if (seen.has(rule.id)) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-id',
        detail: `${path}.id: ${rule.id} is declared twice, so an edge citing it has two meanings`,
      });
      continue;
    }
    seen.add(rule.id);
    if (rule.relation.trim() === '') {
      problems.push({
        path: `${path}.relation`,
        problem: 'empty-relation',
        detail: `${path}.relation is blank, so the edge would assert nothing`,
      });
      continue;
    }
    if (!KINDS.includes(rule.kind)) {
      problems.push({
        path: `${path}.kind`,
        problem: 'unknown-kind',
        detail: `${path}.kind: expected one of ${KINDS.join(', ')}, found ${rule.kind}`,
      });
      continue;
    }
    if (rule.direction !== undefined && !DIRECTIONS.includes(rule.direction)) {
      problems.push({
        path: `${path}.direction`,
        problem: 'unknown-direction',
        detail: `${path}.direction: expected one of ${DIRECTIONS.join(', ')}, found ${rule.direction}`,
      });
      continue;
    }
    if (rule.cues.length === 0) {
      problems.push({
        path: `${path}.cues`,
        problem: 'empty-cues',
        detail: `${path}.cues: a rule with no cue can never fire, which is a rule nobody meant to write`,
      });
      continue;
    }
    const blank = rule.cues.find((cue) => normaliseSurface(cue) === '');
    if (blank !== undefined) {
      problems.push({
        path: `${path}.cues`,
        problem: 'empty-cue',
        detail: `${path}.cues: a blank cue would match two mentions with nothing between them`,
      });
    }
  }
  return Object.freeze(problems);
}

type Mention = {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly words: number;
};

/** The longest declared term starting at this offset, or `undefined`. */
function mentionAt(
  tokens: readonly { readonly key: string; readonly start: number; readonly end: number }[],
  at: number,
  start: number,
  vocabulary: ReadonlySet<string>,
  maxWords: number,
): Mention | undefined {
  let best: Mention | undefined;
  const words: string[] = [];
  for (let take = 1; take <= maxWords; take += 1) {
    const token = tokens[at + take - 1];
    if (token === undefined) break;
    words.push(token.key);
    const key = words.join(' ');
    if (!vocabulary.has(key)) continue;
    // A longer match overwrites a shorter one: `protein kinase` wins over `protein`.
    best = { key, start, end: token.end, words: take };
  }
  return best;
}

/**
 * Every non-overlapping mention in one segment, longest match first at each offset.
 *
 * `skip` counts the tokens a match already consumed, which is what keeps `protein kinase` from also
 * producing a `kinase` mention one token later.
 */
function mentionsOf(
  tokens: readonly { readonly key: string; readonly start: number; readonly end: number }[],
  vocabulary: ReadonlySet<string>,
  maxWords: number,
): readonly Mention[] {
  const mentions: Mention[] = [];
  let skip = 0;
  for (const [at, here] of tokens.entries()) {
    if (skip > 0) {
      skip -= 1;
      continue;
    }
    const mention = mentionAt(tokens, at, here.start, vocabulary, maxWords);
    if (mention === undefined) continue;
    mentions.push(mention);
    skip = mention.words - 1;
  }
  return mentions;
}

/** Mutable edge, so a second sentence can raise its count before the value is frozen. */
type OpenEdge = {
  from: string;
  to: string;
  rule: string;
  relation: string;
  cue: string;
  docId: string;
  start: number;
  end: number;
  kind: 'subsumption' | 'relation';
  count: number;
};

function closed(edge: OpenEdge): Edge {
  return Object.freeze({
    from: edge.from,
    to: edge.to,
    rule: edge.rule,
    relation: edge.relation,
    cue: edge.cue,
    docId: edge.docId,
    span: Object.freeze({ start: edge.start, end: edge.end }),
    count: edge.count,
  });
}

/**
 * Read the documents and return the edges their cues justify.
 *
 * A subject with no type is still a node: the graph records what the text said even where the caller
 * declined to type a term, and only a rule that *declares* a signature can turn that silence into a
 * refusal.
 *
 * The rules are validated here, because this is the entry point a caller reaches for. A caller that
 * has already validated them calls {@link searchEdges} instead: a second validation of the same list
 * cannot fail, and a branch that cannot fail is a branch no test can reach.
 */
export function discoverEdges(
  set: DocumentSet,
  subjects: readonly Subject[],
  rules: readonly EdgeRule[],
): EdgeReading {
  const problems = validateRules(rules);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, graph: searchEdges(set, subjects, rules) };
}

/**
 * The edge search itself.
 *
 * Precondition: `validateRules(rules)` returned nothing. Every other input is read as given — a
 * document the corpus does not hold, a subject list that disagrees with the type space, a rule whose
 * domain nothing declares — because those are held per edge, with a reason, rather than refused.
 */
export function searchEdges(
  set: DocumentSet,
  subjects: readonly Subject[],
  rules: readonly EdgeRule[],
): TermGraph {
  const keys = new Set(subjects.map((subject) => subject.key));
  const types = new Map<string, string>();
  for (const subject of subjects) {
    if (subject.type !== undefined) types.set(subject.key, subject.type);
  }
  let maxWords = 1;
  for (const key of keys) {
    const words = key.split(' ').length;
    if (words > maxWords) maxWords = words;
  }
  const open = new Map<string, OpenEdge>();
  const held: HeldEdge[] = [];
  const parents = new Map<string, string>();
  const cues = rules.map((rule) => ({
    rule,
    phrases: new Set(rule.cues.map((cue) => normaliseSurface(cue))),
  }));
  for (const document of set.documents) {
    for (const part of segment(document.text)) {
      let left: Mention | undefined;
      for (const right of mentionsOf(part.tokens, keys, maxWords)) {
        if (left === undefined) {
          left = right;
          continue;
        }
        const between = normaliseSurface(sliceText(document.text, left.end, right.start));
        const anchor = left;
        left = right;
        for (const { rule, phrases } of cues) {
          if (!phrases.has(between)) continue;
          const from = rule.direction === 'right-to-left' ? right.key : anchor.key;
          const to = rule.direction === 'right-to-left' ? anchor.key : right.key;
          const edge: OpenEdge = {
            from,
            to,
            rule: rule.id,
            relation: rule.relation,
            cue: between,
            docId: document.id,
            start: anchor.start,
            end: right.end,
            kind: rule.kind,
            count: 1,
          };
          const identity = `${rule.kind}|${rule.id}|${from}|${to}`;
          const earlier = open.get(identity);
          if (earlier !== undefined) {
            earlier.count += 1;
            continue;
          }
          const refusal = refusalFor(edge, rule, types, parents);
          if (refusal !== undefined) {
            held.push(
              Object.freeze({
                edge: closed(edge),
                reason: refusal,
                detail: `the corpus agreed ${from} → ${to} via ${JSON.stringify(between)} in ${document.id}`,
              }),
            );
            continue;
          }
          if (rule.kind === 'subsumption') parents.set(from, to);
          open.set(identity, edge);
        }
      }
    }
  }
  const subsumption: Edge[] = [];
  const relations: Edge[] = [];
  for (const edge of open.values()) {
    if (edge.kind === 'subsumption') subsumption.push(closed(edge));
    else relations.push(closed(edge));
  }
  const order = (left: Edge, right: Edge): number =>
    codePointCompare(left.from, right.from) ||
    codePointCompare(left.to, right.to) ||
    codePointCompare(left.rule, right.rule);
  subsumption.sort(order);
  relations.sort(order);
  return Object.freeze({
    nodes: Object.freeze([...keys].sort(codePointCompare)),
    subsumption: Object.freeze(subsumption),
    relations: Object.freeze(relations),
    held: Object.freeze(held),
  });
}

/**
 * Why an edge may not enter the graph, or `undefined` when it may.
 *
 * The cycle walk runs before the second-parent check because a cycle is the more severe statement: an
 * edge that is both a second parent and a cycle would be repaired differently.
 */
function refusalFor(
  edge: OpenEdge,
  rule: EdgeRule,
  types: ReadonlyMap<string, string>,
  parents: ReadonlyMap<string, string>,
): HeldEdgeReason | undefined {
  if (edge.kind === 'subsumption') {
    let at: string | undefined = edge.to;
    while (at !== undefined) {
      if (at === edge.from) return 'would-create-cycle';
      at = parents.get(at);
    }
    const existing = parents.get(edge.from);
    if (existing !== undefined && existing !== edge.to) return 'second-parent';
    return undefined;
  }
  if (rule.domain !== undefined) {
    const type = types.get(edge.from);
    if (type === undefined) return 'untyped-endpoint';
    if (type !== rule.domain) return 'domain-violation';
  }
  if (rule.range !== undefined) {
    const type = types.get(edge.to);
    if (type === undefined) return 'untyped-endpoint';
    if (type !== rule.range) return 'range-violation';
  }
  return undefined;
}
