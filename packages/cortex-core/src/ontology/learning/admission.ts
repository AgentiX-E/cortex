/**
 * The gate a learned term set leaves through: a term is what the corpus can reproduce, not what was said.
 *
 * ## The one property that makes learning admit-able
 *
 * Every other family in this layer decides whether a value *conforms*; this one decides whether a value
 * *exists*. A term claim arrives with three things — a key, a type, and a span — and the span is what
 * makes the claim checkable: `sliceText(corpus[docId], start, end)` normalised must equal the key. That
 * single comparison is what separates extraction from invention, and it is why the check is done here
 * rather than by whoever produced the claim. A model that hallucinates `BRCA3` writes a span, and the
 * span either reproduces `BRCA3` from the document or it does not; there is no third outcome and no
 * branch in which a term enters the graph because the claim looked confident.
 *
 * The same rule closes the "cleanup" hole described in `documents.ts`: a surface normalised past
 * whitespace still reproduces, because whitespace is a spelling difference; a surface stemmed, singularised
 * or translated does not, because those are edits to the evidence.
 *
 * ## Why a held term is not a dropped term
 *
 * A held term carries its reason and the identifiers that came close. The distinction matters for the
 * caller's repair: `untyped` means the type space needs a cue, `span-does-not-reproduce-key` means the
 * proposer edited the surface, and `unknown-document` means the corpus is not the one the proposer read.
 * A pipeline that dropped them would report a clean run over an empty graph.
 *
 * ## Why edges are filtered here and not re-derived
 *
 * `discoverEdges` produced the graph from the corpus, so an edge's endpoints are terms the corpus
 * contains — but admission may still hold a term (`untyped`, say), and an edge into a term that did not
 * enter is an edge into nothing. So every edge is checked against the admitted set, and the ones that
 * fail are *reported* with the edge rather than counted: a silent drop is a fact nobody knows was lost.
 *
 * ## Why a proposed relation needs its own door
 *
 * A cue-derived edge is justified by the words between two mentions, but a model can assert a relation
 * the passage paraphrases and no declared cue will ever match. Refusing all such edges leaves the graph
 * empty on corpora whose wording does not match the rule phrases. A proposal may therefore carry an
 * `edges` list, and each entry is admitted only when its relation is declared by a rule, both endpoints
 * are admitted terms in one document, and a non-blank window of text exists between the two mentions
 * that admission re-reads. The edge is tagged `origin: 'proposal'` and carries that window and both
 * mentions as its span, so a reviewer can re-read exactly what grounded it. The proposal's claim is
 * still checked by the same policy as a cue edge — single inheritance, no cycles, declared domain and
 * range — and every refused claim is held with its reason.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';
import {
  characterLength,
  documentById,
  normaliseSurface,
  sliceText,
  type DocumentSet,
} from './documents.js';
import type { TermCandidate } from './candidates.js';
import { searchEdges, type Edge, type EdgeRule, type TermGraph } from './edges.js';
import type { TypeSpace, TypingReport } from './typing.js';

/** Why a term claim did not enter the graph. Closed, one sentence each, all reachable. */
export type LearnReason =
  | 'not-a-term'
  | 'blank-key'
  | 'unknown-document'
  | 'span-outside-document'
  | 'span-does-not-reproduce-key'
  | 'unknown-type'
  | 'untyped'
  | 'duplicate-key';

/** One sentence per reason, which is the definition of the enum. */
export const LEARN_REASON_MEANING: Readonly<Record<LearnReason, string>> = Object.freeze({
  'not-a-term': 'the value is not a term claim, so it has no key, type or span to check',
  'blank-key': 'the claim carries no surface, so no span could reproduce it',
  'unknown-document':
    'the span names a document the corpus does not hold, so the evidence cannot be re-read',
  'span-outside-document':
    'the span runs past the end of the document or backwards, so it is not a location in the evidence',
  'span-does-not-reproduce-key':
    'the text at the span is not the term, so the claim is an invention rather than an extraction',
  'unknown-type':
    'the type is not one the caller declared, so accepting it would create a class nothing can target',
  untyped:
    'the claim carries no type and the space has none to offer, so the term has no place in the model',
  'duplicate-key':
    'the key is already claimed, and two claims for one key disagree about its type or span',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const LEARN_REASONS: readonly LearnReason[] = Object.freeze(
  Object.keys(LEARN_REASON_MEANING) as LearnReason[],
);

/** A term that entered the graph, with the identifier minted for it. */
export type AdmittedTerm = {
  readonly key: string;
  /** The spelling the proposer saw, preserved as written. */
  readonly form: string;
  readonly type: string;
  /** Content-addressed: `TERM:` and twelve hex digits of the key's digest. */
  readonly id: string;
  readonly span: { readonly docId: string; readonly start: number; readonly end: number };
};

/** A term that did not enter, with the identifiers that came close when there were several. */
export type HeldLearnTerm = {
  readonly path: string;
  readonly key: string;
  readonly reason: LearnReason;
  readonly detail: string;
  readonly candidates: readonly string[];
};

/** An edge whose endpoint did not enter, reported with the edge it was. */
export type DroppedEdge = {
  readonly edge: Edge;
  readonly reason: 'endpoint-not-admitted';
};

/** Why a relation a proposal asserted did not enter the graph. Closed, one sentence each. */
export type ProposedEdgeReason =
  | 'not-an-edge'
  | 'undeclared-relation'
  | 'endpoint-not-admitted'
  | 'unevidenced'
  | 'duplicate-edge'
  | 'second-parent'
  | 'would-create-cycle'
  | 'domain-violation'
  | 'range-violation';

/** One sentence per reason, which is the definition of the enum. */
const PROPOSED_EDGE_MEANING: Readonly<Record<string, string>> = Object.freeze({
  'not-an-edge': 'the value is not a relation claim, so it has no endpoints or relation to check',
  'undeclared-relation':
    'no declared rule carries that relation, so accepting it would mint a label nothing can interpret',
  'endpoint-not-admitted':
    'an endpoint did not enter the graph, so the edge would point at a term no span supports',
  unevidenced:
    'the two admitted mentions do not sit in one document with text between them, so no window grounds the edge',
  'duplicate-edge': 'the edge is already in the graph, so the proposal adds nothing to it',
  'second-parent':
    'the subject already has a parent and the policy is single inheritance, so one of the two claims is wrong',
  'would-create-cycle':
    'accepting it would make a term its own ancestor, and a closure over that never terminates',
  'domain-violation': 'the subject carries a type the declaring rule does not allow as a domain',
  'range-violation': 'the object carries a type the declaring rule does not allow as a range',
});

/** A relation claim that did not enter the graph, with the identifiers it named. */
export type HeldProposedEdge = {
  readonly path: string;
  readonly edge: { readonly from: string; readonly relation: string; readonly to: string };
  readonly reason: ProposedEdgeReason;
  readonly detail: string;
};

/** The admitted graph, the held claims, and the counts that must be zero. */
export type LearningReport = {
  readonly terms: readonly AdmittedTerm[];
  readonly subsumption: readonly Edge[];
  readonly relations: readonly Edge[];
  readonly held: readonly HeldLearnTerm[];
  readonly dropped: readonly DroppedEdge[];
  /** Relation claims the proposal asserted that did not enter the graph, each with its reason. */
  readonly heldEdges: readonly HeldProposedEdge[];
  /**
   * Literal `0`, not `number`.
   *
   * Every admitted term reproduced its key from the span it named, so a fabricated count is not a
   * measurement this code takes — it is a consequence of the only path a term can travel. The field
   * exists because an extraction claim is worthless without it, and the type exists so no future
   * branch can increment it.
   */
  readonly fabricated: 0;
  /** Terms claimed by the proposal, so `terms.length + held.length === total` is checkable. */
  readonly total: number;
  /** Digest over the admitted terms and the surviving edges: two runs of one input, one fingerprint. */
  readonly fingerprint: string;
};

/** Either the report, or the one shape error that made a proposal unreadable. */
export type Learning =
  | { readonly ok: true; readonly report: LearningReport }
  | { readonly ok: false; readonly reason: 'not-a-proposal'; readonly detail: string };

/**
 * The lexical arm's proposal: every cue-typed candidate, with the span the extractor found it at.
 *
 * This is the zero-token arm, and it exists in the library rather than in a test because it is the
 * baseline a model has to beat. Its proposals travel the same road as a model's: the span is handed to
 * `admitLearning`, which re-reads it, so the arm that could fabricate least is also the one that proves
 * the road works.
 */
export function cueProposal(
  candidates: readonly TermCandidate[],
  typing: TypingReport,
): { readonly terms: readonly unknown[] } {
  const types = new Map(typing.typed.map((one) => [one.key, one.type]));
  const terms: unknown[] = [];
  for (const candidate of candidates) {
    const type = types.get(candidate.key);
    if (type === undefined) continue;
    terms.push({
      key: candidate.key,
      form: candidate.form,
      type,
      span: candidate.span,
    });
  }
  return { terms: Object.freeze(terms) };
}

/** What the gate needs to decide: the evidence, the closed type space, and the candidate graph. */
export type LearningContext = {
  readonly documents: DocumentSet;
  readonly typeSpace: TypeSpace;
  readonly graph: TermGraph;
  /**
   * The declared reading rules, when the caller wants admitted terms to be re-read for edges.
   *
   * `graph` was computed over the lexical arm's cue-typed candidates, so a term a model admitted
   * later has no entry there and no edge in it. Supplying the validated rules lets admission run
   * the same edge search over the admitted set, which is the only way a model's term can gain the
   * corpus edges its own spans justify. Omitted keeps the original filter-only contract, so a
   * caller that only inspects the lexical graph is not charged for a second search.
   */
  readonly rules?: readonly EdgeRule[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a value is, for a message a caller can act on without printing the value. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/** The identifier a key mints. Content-addressed so two runs and two machines agree. */
export function termId(key: string): string {
  return `TERM:${hexOf(sha256OfBytes(utf8Of(canonicalJson(normaliseSurface(key))))).slice(0, 12)}`;
}

function held(
  path: string,
  key: string,
  reason: LearnReason,
  detail: string,
  candidates: readonly string[] = [],
): HeldLearnTerm {
  return Object.freeze({
    path,
    key,
    reason,
    detail: `${detail}. ${LEARN_REASON_MEANING[reason]}`,
    candidates: Object.freeze([...candidates]),
  });
}

/** Where a claimed span sits, once it is known to sit somewhere. */
type Span = { readonly docId: string; readonly start: number; readonly end: number };

function readSpan(value: unknown): Span | undefined {
  if (!isRecord(value)) return undefined;
  const docId = value['docId'];
  const start = value['start'];
  const end = value['end'];
  if (typeof docId !== 'string') return undefined;
  if (typeof start !== 'number' || !Number.isInteger(start)) return undefined;
  if (typeof end !== 'number' || !Number.isInteger(end)) return undefined;
  return { docId, start, end };
}

/**
 * Read one claim against the corpus.
 *
 * The order of the checks is the order of the repairs: a claim with no key cannot be located, a key
 * whose document is unknown cannot be re-read, a span outside the document cannot be sliced, and only
 * then does the text decide. Reporting the first failure rather than all of them is deliberate — the
 * later checks cannot say anything true about a claim that has no document.
 */
function resolve(
  path: string,
  entry: unknown,
  context: LearningContext,
): AdmittedTerm | HeldLearnTerm {
  if (!isRecord(entry)) {
    return held(path, '', 'not-a-term', `${path}: expected a record, found ${describe(entry)}`);
  }
  const rawKey = entry['key'];
  if (typeof rawKey !== 'string' || normaliseSurface(rawKey) === '') {
    return held(
      path,
      '',
      'blank-key',
      `${path}.key: expected a non-empty string, found ${describe(rawKey)}`,
    );
  }
  const key = normaliseSurface(rawKey);
  const span = readSpan(entry['span']);
  if (span === undefined) {
    return held(path, key, 'not-a-term', `${path}.span: expected a document, a start and an end`);
  }
  const document = documentById(context.documents, span.docId);
  if (document === undefined) {
    return held(
      path,
      key,
      'unknown-document',
      `${JSON.stringify(span.docId)} is not one of the ${context.documents.documents.length} declared documents`,
      [span.docId],
    );
  }
  const characters = characterLength(document.text);
  if (span.start < 0 || span.end > characters || span.end <= span.start) {
    return held(
      path,
      key,
      'span-outside-document',
      `${path}.span: ${span.start}…${span.end} is not a range inside ${span.docId} of ${characters} characters`,
    );
  }
  const at = normaliseSurface(sliceText(document.text, span.start, span.end));
  if (at !== key) {
    return held(
      path,
      key,
      'span-does-not-reproduce-key',
      `${path}.span reads ${JSON.stringify(at)}, which is not ${JSON.stringify(key)}`,
    );
  }
  const rawType = entry['type'];
  if (rawType === undefined) {
    return held(path, key, 'untyped', `${path}.type: the claim carries none`);
  }
  if (typeof rawType !== 'string') {
    return held(
      path,
      key,
      'unknown-type',
      `${path}.type: expected a string, found ${describe(rawType)}`,
    );
  }
  const declared = context.typeSpace.types.find((one) => one.id === rawType);
  if (declared === undefined) {
    return held(
      path,
      key,
      'unknown-type',
      `${path}.type: ${JSON.stringify(rawType)} is not one of the ${context.typeSpace.types.length} declared types`,
      [rawType],
    );
  }
  const rawForm = entry['form'];
  return Object.freeze({
    key,
    form: typeof rawForm === 'string' && rawForm.trim() !== '' ? rawForm : rawKey,
    type: declared.id,
    id: termId(key),
    span: Object.freeze({ docId: span.docId, start: span.start, end: span.end }),
  });
}

function isRecordEdge(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ProposedClaim = { readonly from: string; readonly relation: string; readonly to: string };

const NO_CLAIM: ProposedClaim = Object.freeze({ from: '', relation: '', to: '' });

/** Read one relation claim, normalising the endpoints and keeping the relation label as declared. */
function readProposedClaim(value: unknown): ProposedClaim | undefined {
  if (!isRecordEdge(value)) return undefined;
  const from = value['from'];
  const relation = value['relation'];
  const to = value['to'];
  if (typeof from !== 'string' || typeof relation !== 'string' || typeof to !== 'string') {
    return undefined;
  }
  const fromKey = normaliseSurface(from);
  const toKey = normaliseSurface(to);
  const label = relation.trim();
  if (fromKey === '' || toKey === '' || label === '') return undefined;
  return Object.freeze({ from: fromKey, relation: label, to: toKey });
}

function heldEdge(
  path: string,
  claim: ProposedClaim,
  reason: ProposedEdgeReason,
  detail: string,
): HeldProposedEdge {
  return Object.freeze({
    path,
    edge: claim,
    reason,
    detail: `${detail}. ${PROPOSED_EDGE_MEANING[reason]}`,
  });
}

type EdgeAdmission = {
  readonly subsumption: readonly Edge[];
  readonly relations: readonly Edge[];
  readonly held: readonly HeldProposedEdge[];
};

/**
 * Admit the relation claims a proposal asserted.
 *
 * Cue-derived edges already in the graph are seeded first so a proposal cannot displace a rule-backed
 * edge with the same identity. Each accepted claim becomes an edge whose `cue` is the normalised text
 * between the two admitted mentions and whose `span` covers both mentions, tagged
 * `origin: 'proposal'`. The policy checks match `searchEdges`: a subsumption edge may not close a
 * cycle or give a subject a second parent, and a relation rule's declared domain and range apply.
 */
function admitProposedEdges(
  claims: readonly unknown[],
  context: LearningContext,
  admittedTerms: ReadonlyMap<string, AdmittedTerm>,
  cueSubsumption: readonly Edge[],
  cueRelations: readonly Edge[],
): EdgeAdmission {
  const subsumption: Edge[] = [...cueSubsumption];
  const relations: Edge[] = [...cueRelations];
  const heldOut: HeldProposedEdge[] = [];
  const rules = context.rules ?? [];
  const byRelation = new Map<string, EdgeRule>();
  for (const rule of rules) {
    if (!byRelation.has(rule.relation)) byRelation.set(rule.relation, rule);
  }
  const seen = new Set<string>();
  const parents = new Map<string, string>();
  for (const edge of subsumption) {
    parents.set(edge.from, edge.to);
    seen.add(`subsumption|${edge.relation}|${edge.from}|${edge.to}`);
  }
  for (const edge of relations) seen.add(`relation|${edge.relation}|${edge.from}|${edge.to}`);

  for (const [index, entry] of claims.entries()) {
    const path = `$.edges[${index}]`;
    const claim = readProposedClaim(entry);
    if (claim === undefined) {
      heldOut.push(
        heldEdge(path, NO_CLAIM, 'not-an-edge', `${path}: expected from, relation and to strings`),
      );
      continue;
    }
    const rule = byRelation.get(claim.relation);
    if (rule === undefined) {
      heldOut.push(
        heldEdge(
          path,
          claim,
          'undeclared-relation',
          `${path}.relation: ${JSON.stringify(claim.relation)} is not carried by any of the ${rules.length} declared rules`,
        ),
      );
      continue;
    }
    const fromTerm = admittedTerms.get(claim.from);
    const toTerm = admittedTerms.get(claim.to);
    if (fromTerm === undefined || toTerm === undefined) {
      const missing = fromTerm === undefined ? claim.from : claim.to;
      heldOut.push(
        heldEdge(
          path,
          claim,
          'endpoint-not-admitted',
          `${path}: ${JSON.stringify(missing)} did not enter the graph`,
        ),
      );
      continue;
    }
    if (fromTerm.span.docId !== toTerm.span.docId) {
      heldOut.push(
        heldEdge(
          path,
          claim,
          'unevidenced',
          `${path}: ${claim.from} and ${claim.to} were admitted in different documents`,
        ),
      );
      continue;
    }
    // Both spans were read from this document during term admission, so the lookup cannot miss.
    const document = documentById(context.documents, fromTerm.span.docId)!;
    const [left, right] =
      fromTerm.span.start <= toTerm.span.start
        ? [fromTerm.span, toTerm.span]
        : [toTerm.span, fromTerm.span];
    const between =
      left.end <= right.start
        ? normaliseSurface(sliceText(document.text, left.end, right.start))
        : '';
    if (between === '') {
      heldOut.push(
        heldEdge(
          path,
          claim,
          'unevidenced',
          `${path}: no non-blank text separates ${claim.from} and ${claim.to} in ${document.id}`,
        ),
      );
      continue;
    }
    const identity = `${rule.kind}|${rule.relation}|${claim.from}|${claim.to}`;
    if (seen.has(identity)) {
      heldOut.push(
        heldEdge(
          path,
          claim,
          'duplicate-edge',
          `${path}: ${claim.from} ${claim.relation} ${claim.to} is already in the graph`,
        ),
      );
      continue;
    }
    if (rule.kind === 'subsumption') {
      let at: string | undefined = claim.to;
      let cycle = false;
      while (at !== undefined) {
        if (at === claim.from) {
          cycle = true;
          break;
        }
        at = parents.get(at);
      }
      if (cycle) {
        heldOut.push(
          heldEdge(
            path,
            claim,
            'would-create-cycle',
            `${path}: ${claim.from} → ${claim.to} would close a cycle`,
          ),
        );
        continue;
      }
      const existing = parents.get(claim.from);
      if (existing !== undefined && existing !== claim.to) {
        heldOut.push(
          heldEdge(
            path,
            claim,
            'second-parent',
            `${path}: ${claim.from} already has parent ${existing}`,
          ),
        );
        continue;
      }
    } else {
      if (rule.domain !== undefined && fromTerm.type !== rule.domain) {
        heldOut.push(
          heldEdge(
            path,
            claim,
            'domain-violation',
            `${path}: ${claim.from} is ${fromTerm.type}, not ${rule.domain}`,
          ),
        );
        continue;
      }
      if (rule.range !== undefined && toTerm.type !== rule.range) {
        heldOut.push(
          heldEdge(
            path,
            claim,
            'range-violation',
            `${path}: ${claim.to} is ${toTerm.type}, not ${rule.range}`,
          ),
        );
        continue;
      }
    }
    const edge: Edge = Object.freeze({
      from: claim.from,
      to: claim.to,
      rule: rule.id,
      relation: rule.relation,
      cue: between,
      docId: document.id,
      span: Object.freeze({ start: left.start, end: right.end }),
      count: 1,
      origin: 'proposal',
    });
    seen.add(identity);
    if (rule.kind === 'subsumption') {
      subsumption.push(edge);
      parents.set(claim.from, claim.to);
    } else {
      relations.push(edge);
    }
  }
  return { subsumption, relations, held: heldOut };
}

function orderEdges(edges: Edge[]): readonly Edge[] {
  edges.sort(
    (left, right) =>
      codePointCompare(left.from, right.from) ||
      codePointCompare(left.to, right.to) ||
      codePointCompare(left.rule, right.rule),
  );
  return Object.freeze(edges);
}

/**
 * Admit a learned term set.
 *
 * The proposal is `unknown` on purpose: it is what a model returned, or what a lexical pass computed,
 * and the two arms are admitted by the same code so a measurement can attribute a difference to the
 * arm rather than to the gate. `total` counts the claims that arrived, not the terms that survived, so
 * a proposer that returns nothing is visible as a zero rather than as a clean run.
 */
export function admitLearning(proposal: unknown, context: LearningContext): Learning {
  if (!isRecord(proposal)) {
    return {
      ok: false,
      reason: 'not-a-proposal',
      detail: `$: expected a record with a terms list, found ${describe(proposal)}`,
    };
  }
  const claims = proposal['terms'];
  if (!Array.isArray(claims)) {
    return {
      ok: false,
      reason: 'not-a-proposal',
      detail: `$.terms: expected a list, found ${describe(claims)}`,
    };
  }
  const edgeClaims = proposal['edges'];
  if (edgeClaims !== undefined && !Array.isArray(edgeClaims)) {
    return {
      ok: false,
      reason: 'not-a-proposal',
      detail: `$.edges: expected a list, found ${describe(edgeClaims)}`,
    };
  }
  const terms: AdmittedTerm[] = [];
  const heldTerms: HeldLearnTerm[] = [];
  const byKey = new Map<string, AdmittedTerm>();
  for (const [index, entry] of claims.entries()) {
    const path = `$.terms[${index}]`;
    const outcome = resolve(path, entry, context);
    if ('reason' in outcome) {
      heldTerms.push(outcome);
      continue;
    }
    const earlier = byKey.get(outcome.key);
    if (earlier !== undefined) {
      heldTerms.push(
        held(
          path,
          outcome.key,
          'duplicate-key',
          `${path}.key: ${outcome.key} is already admitted at ${earlier.id}`,
          [earlier.id],
        ),
      );
      continue;
    }
    byKey.set(outcome.key, outcome);
    terms.push(outcome);
  }
  terms.sort((left, right) => codePointCompare(left.key, right.key));
  const admitted = new Set(byKey.keys());
  let cueSubsumption: readonly Edge[];
  let cueRelations: readonly Edge[];
  let dropped: readonly DroppedEdge[];
  if (context.rules !== undefined) {
    // The rules were validated where the gate was declared; the search reads the admitted terms as
    // its only vocabulary, so every edge it can return has both endpoints in the admitted set.
    const rebuilt = searchEdges(
      context.documents,
      terms.map((one) => ({ key: one.key, type: one.type })),
      context.rules,
    );
    cueSubsumption = rebuilt.subsumption;
    cueRelations = rebuilt.relations;
    dropped = [];
  } else {
    const removed: DroppedEdge[] = [];
    const keep = (edge: Edge): boolean => {
      if (admitted.has(edge.from) && admitted.has(edge.to)) return true;
      removed.push(Object.freeze({ edge, reason: 'endpoint-not-admitted' }));
      return false;
    };
    cueSubsumption = context.graph.subsumption.filter(keep);
    cueRelations = context.graph.relations.filter(keep);
    dropped = removed;
  }
  const proposed =
    edgeClaims === undefined
      ? { subsumption: cueSubsumption, relations: cueRelations, held: [] as HeldProposedEdge[] }
      : admitProposedEdges(edgeClaims, context, byKey, cueSubsumption, cueRelations);
  const subsumption = orderEdges([...proposed.subsumption]);
  const relations = orderEdges([...proposed.relations]);
  const fingerprint = hexOf(
    sha256OfBytes(
      utf8Of(
        canonicalJson({
          terms: terms.map((one) => [one.key, one.type, one.id]),
          subsumption: subsumption.map((one) => [one.from, one.to, one.relation]),
          relations: relations.map((one) => [one.from, one.to, one.relation]),
        }),
      ),
    ),
  );
  return {
    ok: true,
    report: Object.freeze({
      terms: Object.freeze(terms),
      subsumption: Object.freeze(subsumption),
      relations: Object.freeze(relations),
      held: Object.freeze(heldTerms),
      dropped: Object.freeze(dropped),
      heldEdges: Object.freeze(proposed.held),
      fabricated: 0,
      total: claims.length,
      fingerprint,
    }),
  };
}
