/**
 * Proposer proposals: the host-injected LLM port, the citation-checked proposal it returns, and the
 * human decision over that proposal.
 *
 * ## Why the port is a type, not a client
 *
 * The portal runs no model and imports no model SDK. A host that wants a model-proposed answer
 * injects one function — {@link LlmProposer} — into the playground server options; the portal
 * hands it the question and the passages the extractive reader ranked, and takes back a plain
 * reply `{ answer, citations }`. Nothing in this package names a provider, reads an API key or
 * holds a base URL, so the same port serves a local model, a remote model or a test double
 * without a lock-in and without the layer knowing the difference.
 *
 * ## Citation discipline is checked here, not trusted
 *
 * A model can invent an answer, and it can cite a passage id that was never offered. The first is
 * a matter of quality a person judges; the second is a structural fault the portal refuses by
 * name (`unknown-citation`) before the answer becomes a proposal, and an answer that cites nothing
 * is refused as `uncited`. The proposal therefore always carries at least one citation into the
 * passages the proposer was actually given, and a person reads that answer beside the citations
 * before deciding.
 *
 * ## Why a proposal is a value and a decision is a replayable transition
 *
 * `proposalOf`, `decideProposal`, `putProposal` and `decideProposalBook` are pure functions over
 * frozen values, the same shape the approval queue and the card replica already use. The id of a
 * proposal is derived from its question and answer (`proposalId`), so asking the same question and
 * getting the same answer yields the same proposal rather than a duplicate, and a repeated
 * decision is a `replay: true` with the same object. A decision in the other direction is a
 * `decision-conflict`, because an approval record that can disagree with itself is not a record.
 *
 * ## What a decision does not do by itself
 *
 * Approving a proposal does not write a memory card here: `proposalCard` names the card the
 * approval stands for and the HTTP layer writes it only when the decision is the first approval,
 * after the decision itself was recorded. Keeping the transition pure is what lets a test replay
 * a decision without a disk and lets the caller order the writes.
 */

import { canonicalJson, sha256Hex } from '@agentix-e/cortex-core/ontology';

import type { CardDraft } from './cards.js';
import type { TreeNode } from './components.js';
import type { Passage } from './qa.js';

/** The version tag a serialised proposal book carries; a reader refuses any other number. */
export const PROPOSAL_BOOK_VERSION = 1;

/** Where a proposal is in its lifecycle. Closed. */
export const PROPOSAL_STATUSES = ['pending', 'approved', 'denied'] as const;

/** The lifecycle of one proposal. */
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** What a human can decide about a proposal. Closed. */
export const PROPOSAL_DECISIONS = ['approve', 'deny'] as const;

/** One human decision over a proposal. */
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];

/** What the portal hands the proposer: the question and the passages it may cite. */
export type ProposalRequest = {
  readonly question: string;
  readonly passages: readonly Passage[];
};

/** What a proposer returns: an answer and the ids of the offered passages it rests on. */
export type ProposalReply = {
  readonly answer: string;
  readonly citations: readonly string[];
};

/** The host-injected LLM port. One call, one question, no state the portal can see. */
export type LlmProposer = (request: ProposalRequest) => Promise<ProposalReply>;

/** One proposal: the question, the answer, the checked citations and the human decision so far. */
export type Proposal = {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly citations: readonly string[];
  readonly status: ProposalStatus;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
};

/** The whole proposal book: every proposal in admission order. */
export type ProposalBook = {
  readonly version: typeof PROPOSAL_BOOK_VERSION;
  readonly proposals: readonly Proposal[];
};

/** Every way a proposal can be refused. Closed. */
export type ProposalProblemKind =
  | 'bad-field'
  | 'bad-reply'
  | 'uncited'
  | 'unknown-citation'
  | 'duplicate-id'
  | 'unknown-proposal'
  | 'decision-conflict';

/** One named problem with the detail a person can read. */
export type ProposalProblem = {
  readonly kind: ProposalProblemKind;
  readonly detail: string;
};

/** The outcome of turning a proposer reply into a proposal. */
export type ProposalOutcome =
  | { readonly ok: true; readonly proposal: Proposal }
  | { readonly ok: false; readonly problems: readonly ProposalProblem[] };

/** The outcome of one decision over a proposal. */
export type DecisionOutcome =
  | { readonly ok: true; readonly replay: boolean; readonly proposal: Proposal }
  | { readonly ok: false; readonly problems: readonly ProposalProblem[] };

/** The outcome of admitting one proposal into a book. */
export type PutOutcome =
  | {
      readonly ok: true;
      readonly replay: boolean;
      readonly book: ProposalBook;
      readonly proposal: Proposal;
    }
  | { readonly ok: false; readonly problems: readonly ProposalProblem[] };

/** The outcome of recording one decision in a book. */
export type DecideOutcome =
  | {
      readonly ok: true;
      readonly replay: boolean;
      readonly book: ProposalBook;
      readonly proposal: Proposal;
    }
  | { readonly ok: false; readonly problems: readonly ProposalProblem[] };

const STATUS_FIELDS: readonly string[] = ['decidedBy', 'decidedAt'];
const PROPOSAL_FIELDS: readonly string[] = [
  'id',
  'question',
  'answer',
  'citations',
  'status',
  ...STATUS_FIELDS,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function problem(kind: ProposalProblemKind, detail: string): ProposalProblem {
  return Object.freeze({ kind, detail });
}

function refused(problems: readonly ProposalProblem[]): {
  readonly ok: false;
  readonly problems: readonly ProposalProblem[];
} {
  return { ok: false, problems: Object.freeze([...problems]) };
}

function isStatus(value: unknown): value is ProposalStatus {
  return typeof value === 'string' && (PROPOSAL_STATUSES as readonly string[]).includes(value);
}

function isDecision(value: unknown): value is ProposalDecision {
  return typeof value === 'string' && (PROPOSAL_DECISIONS as readonly string[]).includes(value);
}

/** An empty book: no proposals yet. */
export function emptyProposalBook(): ProposalBook {
  return Object.freeze({ version: PROPOSAL_BOOK_VERSION, proposals: Object.freeze([]) });
}

/** The content-derived id of one question/answer pair; the same pair always gets the same id. */
export function proposalId(question: string, answer: string): string {
  return `proposal-${sha256Hex(canonicalJson({ answer, question })).slice(0, 16)}`;
}

/** The digest an approval token over this proposal is signed against. */
export function proposalDigest(proposal: Proposal): string {
  return sha256Hex(
    canonicalJson({
      question: proposal.question,
      answer: proposal.answer,
      citations: proposal.citations,
    }),
  );
}

/**
 * Turn one proposer reply into a proposal, checking the citation discipline.
 *
 * A blank question is a caller mistake and throws; a reply that is not an object, has no string
 * answer or a blank one, or carries a citations field that is not an array of non-blank strings is
 * refused as `bad-reply`. A reply with no citations is refused as `uncited`; a citation that was
 * not among the offered passage ids is refused as `unknown-citation`. Repeated citations are
 * dropped keeping the first occurrence, and the proposal stays pending until a person decides.
 */
export function proposalOf(
  question: string,
  reply: unknown,
  offeredIds: readonly string[],
): ProposalOutcome {
  if (!nonBlankString(question)) throw new Error('proposalOf needs a non-blank question');
  if (!isRecord(reply)) {
    return refused([problem('bad-reply', 'the proposer reply is not an object')]);
  }
  const answer = reply['answer'];
  if (!nonBlankString(answer)) {
    return refused([problem('bad-reply', 'the proposer reply needs a non-blank string answer')]);
  }
  const raw = reply['citations'];
  if (!Array.isArray(raw)) {
    return refused([problem('bad-reply', 'the proposer reply needs a citations array')]);
  }
  const problems: ProposalProblem[] = [];
  const offered = new Set(offeredIds);
  const citations: string[] = [];
  for (const item of raw) {
    if (!nonBlankString(item)) {
      problems.push(problem('bad-reply', 'every citation must be a non-blank string'));
      continue;
    }
    if (!offered.has(item)) {
      problems.push(problem('unknown-citation', `citation "${item}" was not offered`));
      continue;
    }
    if (!citations.includes(item)) citations.push(item);
  }
  if (problems.length === 0 && citations.length === 0) {
    problems.push(problem('uncited', 'the proposer reply cites no passage'));
  }
  if (problems.length > 0) return refused(problems);
  return {
    ok: true,
    proposal: Object.freeze({
      id: proposalId(question, answer),
      question,
      answer,
      citations: Object.freeze(citations),
      status: 'pending' as const,
    }),
  };
}

/**
 * Record one human decision over a proposal.
 *
 * A pending proposal becomes approved or denied with the actor and instant; deciding it the same
 * way again is `replay: true` with the same proposal; deciding it the other way is a
 * `decision-conflict`. A blank decision, actor or instant is a `bad-field` refusal rather than a
 * throw, because the HTTP layer maps form fields straight here.
 */
export function decideProposal(
  proposal: Proposal,
  decision: unknown,
  actor: unknown,
  at: unknown,
): DecisionOutcome {
  if (!isDecision(decision)) {
    return refused([problem('bad-field', 'decision must be approve or deny')]);
  }
  if (!nonBlankString(actor)) {
    return refused([problem('bad-field', 'actor must be a non-blank string')]);
  }
  if (!nonBlankString(at)) {
    return refused([problem('bad-field', 'at must be a non-blank string')]);
  }
  if (proposal.status !== 'pending') {
    const chosen: ProposalStatus = decision === 'approve' ? 'approved' : 'denied';
    if (proposal.status === chosen) {
      return { ok: true, replay: true, proposal };
    }
    return refused([
      problem('decision-conflict', `proposal "${proposal.id}" is already ${proposal.status}`),
    ]);
  }
  const next: Proposal = Object.freeze({
    ...proposal,
    status: decision === 'approve' ? ('approved' as const) : ('denied' as const),
    decidedBy: actor,
    decidedAt: at,
  });
  return { ok: true, replay: false, proposal: next };
}

/**
 * The memory card an approval of this proposal stands for: the answer and its question, tagged as
 * a proposal, under the proposal's own id so a repeated approval replaces the same card.
 */
export function proposalCard(proposal: Proposal): CardDraft {
  return Object.freeze({
    id: proposal.id,
    text: `Q: ${proposal.question}\nA: ${proposal.answer}`,
    tags: Object.freeze(['proposal', ...proposal.citations.map((id) => `cited:${id}`)]),
  });
}

/**
 * Admit one proposal into a book.
 *
 * A proposal whose id is already present is a replay when the stored proposal is the same one by
 * value, and a `duplicate-id` refusal when it is not — the only way that can happen is a book that
 * was constructed around `putProposal`, since `parseProposalBook` checks the derived id.
 */
export function putProposal(book: ProposalBook, proposal: Proposal): PutOutcome {
  const existing = book.proposals.find((one) => one.id === proposal.id);
  if (existing !== undefined) {
    if (canonicalJson(existing) !== canonicalJson(proposal)) {
      return refused([
        problem(
          'duplicate-id',
          `proposal id "${proposal.id}" is already taken by another proposal`,
        ),
      ]);
    }
    return { ok: true, replay: true, book, proposal: existing };
  }
  const next: ProposalBook = Object.freeze({
    version: PROPOSAL_BOOK_VERSION,
    proposals: Object.freeze([...book.proposals, proposal]),
  });
  return { ok: true, replay: false, book: next, proposal };
}

/** Record one decision in a book, by proposal id. Unknown ids are `unknown-proposal`. */
export function decideProposalBook(
  book: ProposalBook,
  id: string,
  decision: unknown,
  actor: unknown,
  at: unknown,
): DecideOutcome {
  const proposal = book.proposals.find((one) => one.id === id);
  if (proposal === undefined) {
    return refused([problem('unknown-proposal', `no proposal has id "${id}"`)]);
  }
  const decided = decideProposal(proposal, decision, actor, at);
  if (!decided.ok) return decided;
  if (decided.replay) {
    return { ok: true, replay: true, book, proposal: decided.proposal };
  }
  const next: ProposalBook = Object.freeze({
    version: PROPOSAL_BOOK_VERSION,
    proposals: Object.freeze(book.proposals.map((one) => (one.id === id ? decided.proposal : one))),
  });
  return { ok: true, replay: false, book: next, proposal: decided.proposal };
}

/** Serialise a book as the file text `parseProposalBook` reads back. */
export function serialiseProposalBook(book: ProposalBook): string {
  return `${JSON.stringify(book, null, 2)}\n`;
}

function parseProposal(value: unknown, index: number): Proposal {
  const at = `proposal book entry ${index}`;
  if (!isRecord(value)) throw new Error(`${at} must be an object`);
  for (const field of Object.keys(value)) {
    if (!PROPOSAL_FIELDS.includes(field)) {
      throw new Error(`${at} has unexpected field "${field}"`);
    }
  }
  const id = value['id'];
  if (!nonBlankString(id)) throw new Error(`${at} field "id" must be a non-blank string`);
  const question = value['question'];
  if (!nonBlankString(question)) {
    throw new Error(`${at} field "question" must be a non-blank string`);
  }
  const answer = value['answer'];
  if (!nonBlankString(answer)) throw new Error(`${at} field "answer" must be a non-blank string`);
  const raw = value['citations'];
  if (!Array.isArray(raw)) throw new Error(`${at} field "citations" must be an array`);
  const citations: string[] = [];
  for (const item of raw) {
    if (!nonBlankString(item)) {
      throw new Error(`${at} field "citations" must hold non-blank strings`);
    }
    citations.push(item);
  }
  if (citations.length === 0) throw new Error(`${at} must cite at least one passage`);
  const status = value['status'];
  if (!isStatus(status)) {
    throw new Error(`${at} field "status" must be pending, approved or denied`);
  }
  const decidedBy = value['decidedBy'];
  const decidedAt = value['decidedAt'];
  if (status === 'pending' && (decidedBy !== undefined || decidedAt !== undefined)) {
    throw new Error(`${at} is pending and must not carry a decision`);
  }
  if (status !== 'pending') {
    if (!nonBlankString(decidedBy) || !nonBlankString(decidedAt)) {
      throw new Error(`${at} is ${status} and needs decidedBy and decidedAt`);
    }
  }
  const expected = proposalId(question, answer);
  if (id !== expected) {
    throw new Error(`${at} id "${id}" does not match its question and answer ("${expected}")`);
  }
  return Object.freeze({
    id,
    question,
    answer,
    citations: Object.freeze(citations),
    status,
    ...(status === 'pending'
      ? {}
      : { decidedBy: decidedBy as string, decidedAt: decidedAt as string }),
  });
}

/**
 * Parse the text of a proposal book, refusing the first violation by name.
 *
 * A malformed book is a caller-visible error: a store that cannot be read must not quietly become
 * an empty book, or every proposal a person already decided would be forgotten on the next write.
 * The derived-id check is what makes a hand-edited answer impossible to slip in under an id the
 * approvals already reference.
 */
export function parseProposalBook(text: string): ProposalBook {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('proposal book is not valid JSON');
  }
  if (!isRecord(raw)) throw new Error('a proposal book must be a JSON object');
  if (raw['version'] !== PROPOSAL_BOOK_VERSION) {
    throw new Error(`a proposal book must have version ${PROPOSAL_BOOK_VERSION}`);
  }
  const listed = raw['proposals'];
  if (!Array.isArray(listed)) throw new Error('proposal book proposals must be an array');
  const proposals = listed.map((value, index) => parseProposal(value, index));
  const seen = new Set<string>();
  for (const proposal of proposals) {
    if (seen.has(proposal.id)) {
      throw new Error(`proposal book repeats proposal id "${proposal.id}"`);
    }
    seen.add(proposal.id);
  }
  return Object.freeze({
    version: PROPOSAL_BOOK_VERSION,
    proposals: Object.freeze(proposals),
  });
}

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function statusTone(status: ProposalStatus): string {
  if (status === 'approved') return 'product';
  return status === 'denied' ? 'gap' : 'instrument';
}

/**
 * The component view of one proposal book: the counts by status and one badge per proposal named
 * by its id and status. Answers, questions and citations stay out of the tree; the page prints
 * them as escaped text.
 */
export function proposalComponent(book: ProposalBook): TreeNode {
  let pending = 0;
  let approved = 0;
  let denied = 0;
  const badges: TreeNode[] = [];
  for (const proposal of book.proposals) {
    if (proposal.status === 'approved') approved += 1;
    else if (proposal.status === 'denied') denied += 1;
    else pending += 1;
    badges.push({
      kind: 'badge',
      props: { text: `${proposal.id}: ${proposal.status}`, tone: statusTone(proposal.status) },
    });
  }
  return {
    kind: 'panel',
    props: { title: 'Proposals' },
    children: [
      metric('proposals', String(book.proposals.length)),
      metric('pending', String(pending)),
      metric('approved', String(approved)),
      metric('denied', String(denied)),
      ...badges,
    ],
  };
}
