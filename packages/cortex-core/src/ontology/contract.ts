/**
 * The five things a memory kernel does, and what each of them must carry before it may happen.
 *
 * ## Why an action contract and not a schema
 *
 * A schema says what a document looks like. A contract says what an *act* means. The difference is
 * visible in one row: `answer` requires evidence, `abstain` requires a reason, and neither is a
 * shape. A payload `{ question, evidence: [] }` is a well-formed answer object with no answer in it,
 * and a layer that validates shapes will accept it and then score it as a confident wrong answer --
 * which is exactly the failure the abstention metric exists to catch, produced by the layer itself.
 *
 * So the five actions carry the product's promise as preconditions:
 *
 * | action | requires | because |
 * | --- | --- | --- |
 * | `remember` | `text`, `observedAt` | a memory with no text is a timestamped nothing, and a write with no instant cannot be ordered against another |
 * | `forget` | `target`, `reason` | a removal with no reason is indistinguishable from data loss |
 * | `recall` | `subject`, `asOf` | a recall is about an entity at an instant |
 * | `answer` | `question`, `evidence` | an answer to nothing cannot be scored, and an answer with no evidence is an abstention |
 * | `abstain` | `question`, `reason` | refusing to answer is a claim, and a claim needs a reason |
 *
 * ## Why every violation is reported, and each names its path
 *
 * The policy is "all-required", and it is a statement about the *report*: a caller told one missing
 * field per round-trip fixes a payload one round-trip at a time. `checkAction` therefore walks every
 * requirement and returns them sorted by path, which also makes the verdict stable under a payload
 * whose key order varies -- the canonical-form lesson from `canonical.ts`, applied to a report.
 *
 * ## Why the reason enum is derived from its own meaning map
 *
 * `REASON_MEANING` is the definition, `CONTRACT_REASONS` is `Object.keys` of it, and the type is
 * `keyof typeof REASON_MEANING`. Three statements that cannot disagree, because there is one fact.
 * The alternative -- an array and a type maintained side by side -- drifts on the first commit that
 * adds a reason and does not add the sentence, and the drift is invisible: the enum still type-checks.
 *
 * ## Why the audit log is chained
 *
 * `O-44` asks that the existing prefix be byte-identical after an append. That is true of any
 * persistent list, and it is not enough: a list that is byte-identical *after an honest append* says
 * nothing about a list edited *between* appends, and "who deleted the refusal" is the question an
 * audit log is asked. So each record carries the digest of its predecessor and its own body, and
 * `verifyLedger` recomputes the chain. The append-only property is then two facts, not one: appending
 * cannot rewrite history (the prefix is shared by reference, not copied), and rewriting history is
 * detectable (the chain breaks at the record that moved).
 *
 * This log is not `approval.ts`'s `Decision` log, and the two are deliberately separate. That one
 * records decisions about the TBox -- proposed, reviewed, published -- and is read by a curator. This
 * one records attempts on the kernel's five actions and is read by an operator asking "why was this
 * question not answered". One table serving both would have to be filtered by every reader of either.
 */

import { sha256Hex } from '../cache/sha256.js';
import { canonicalJson } from './canonical.js';
import { codePointCompare } from './terms.js';

/** The five actions the kernel exposes. Closed, because an action with no contract is not callable. */
export type KernelAction = 'remember' | 'forget' | 'recall' | 'answer' | 'abstain';

/** How a requirement is satisfied. Four kinds, and each has its own refusals. */
export type RequirementKind = 'text' | 'list' | 'timestamp' | 'iri';

/**
 * Why an attempt was refused.
 *
 * Every member is a different *repair*, which is the test of whether two reasons are one:
 *
 * - `unknown-action` — name an action the contract defines;
 * - `missing-field` — add the field;
 * - `wrong-type` — the field is there and is not the kind of thing it claims to be;
 * - `empty-field` — the field is the right type and empty;
 * - `unzoned-timestamp` — the stamp is a date; add an offset;
 * - `malformed-timestamp` — the stamp is not a date;
 * - `not-an-iri` — the string is not an identity.
 *
 * `unzoned` before `malformed` would be the wrong order for a reader and the right order for a
 * parser: `Date.parse` reads an offset-less string in the *host's* zone, so a stamp that is
 * unparseable is refused as malformed before its missing offset is mentioned.
 */
export type ContractReason =
  | 'unknown-action'
  | 'missing-field'
  | 'wrong-type'
  | 'empty-field'
  | 'unzoned-timestamp'
  | 'malformed-timestamp'
  | 'not-an-iri';

/** The sentence an operator reads in the log, one per reason. The definition of the enum. */
export const REASON_MEANING: Readonly<Record<ContractReason, string>> = Object.freeze({
  'unknown-action': 'the action is not one the contract defines, so no precondition was checked',
  'missing-field': 'the field the action is defined by is absent',
  'wrong-type': 'the field is present and is not of the kind the action requires',
  'empty-field': 'the field is present, the right kind, and empty',
  'unzoned-timestamp': 'the stamp is a date with no offset, which would be read in the host zone',
  'malformed-timestamp': 'the value is not a parseable date at all',
  'not-an-iri': 'the value is not an absolute IRI, so it cannot name anything',
});

/**
 * The enum as a list, derived from the map rather than restated beside it.
 *
 * Exported because a test that wants to prove "no other reason can be produced" needs the whole set,
 * and because a caller rendering a legend should iterate the definition rather than a copy of it.
 */
export const CONTRACT_REASONS: readonly ContractReason[] = Object.freeze(
  Object.keys(REASON_MEANING) as ContractReason[],
);

/** One precondition. `path` is a top-level field name: the kernel's actions are flat on purpose. */
export type KernelRequirement = {
  readonly path: string;
  readonly kind: RequirementKind;
  readonly why: string;
};

/** The requirements of one action, in the order a reader should read them. */
export type ActionContract = {
  readonly action: KernelAction;
  readonly requires: readonly KernelRequirement[];
};

/**
 * Every action's contract.
 *
 * Typed as a total `Record`, so adding a member to `KernelAction` and forgetting its contract is a
 * compile error rather than an action that silently accepts anything.
 */
export const ACTION_CONTRACTS = Object.freeze({
  remember: Object.freeze([
    {
      path: 'text',
      kind: 'text',
      why: 'a memory with no text is a timestamped nothing',
    },
    {
      path: 'observedAt',
      kind: 'timestamp',
      why: 'a write with no observation instant cannot be ordered against another write',
    },
  ]),
  forget: Object.freeze([
    {
      path: 'target',
      kind: 'iri',
      why: 'a removal names the memory it removes',
    },
    {
      path: 'reason',
      kind: 'text',
      why: 'a removal with no reason cannot be audited, and an unauditable delete is data loss',
    },
  ]),
  recall: Object.freeze([
    {
      path: 'subject',
      kind: 'iri',
      why: 'a recall is about an entity, and an entity is an IRI',
    },
    {
      path: 'asOf',
      kind: 'timestamp',
      why: 'a recall is evaluated at an instant, and an instant with no offset is the host clock',
    },
  ]),
  answer: Object.freeze([
    {
      path: 'question',
      kind: 'text',
      why: 'an answer to nothing cannot be scored against anything',
    },
    {
      path: 'evidence',
      kind: 'list',
      why: 'an answer with no evidence is an abstention; say so with `abstain` instead',
    },
  ]),
  abstain: Object.freeze([
    {
      path: 'question',
      kind: 'text',
      why: 'an abstention is an abstention about something, or it is a refusal to work',
    },
    {
      path: 'reason',
      kind: 'text',
      why: 'refusing to answer is a claim about the evidence, and a claim needs a reason',
    },
  ]),
} satisfies Record<KernelAction, readonly KernelRequirement[]>);

/** The five actions, derived from the table so the two cannot disagree. */
export const KERNEL_ACTIONS: readonly KernelAction[] = Object.freeze(
  Object.keys(ACTION_CONTRACTS) as KernelAction[],
);

/** One unmet precondition. `path` is null only for `unknown-action`, which names no field. */
export type ContractViolation = {
  readonly reason: ContractReason;
  readonly path: string | null;
  readonly detail: string;
};

/** The verdict. A refusal carries every violation, sorted by path. */
export type ContractVerdict =
  { readonly ok: true } | { readonly ok: false; readonly violations: readonly ContractViolation[] };

/** A problem with the contract itself, found by `validateContracts`. */
export type ContractProblem = {
  readonly action: string;
  readonly problem: string;
};

/**
 * Check the contract for the failures that would make its verdicts meaningless.
 *
 * The three are not hypothetical: an empty path makes a refusal unactionable, a duplicate path makes
 * "which field" ambiguous, and a requirement with no `why` is a rule an operator cannot be told about.
 * An action with no requirements is an action that accepts anything, which is the absence of a
 * contract wearing one.
 */
export function validateContracts(
  contracts: readonly ActionContract[] = KERNEL_ACTIONS.map((action) => ({
    action,
    requires: ACTION_CONTRACTS[action],
  })),
): readonly ContractProblem[] {
  const problems: ContractProblem[] = [];
  for (const contract of contracts) {
    if (contract.requires.length === 0) {
      problems.push({ action: contract.action, problem: 'no requirements' });
      continue;
    }
    const seen = new Set<string>();
    for (const requirement of contract.requires) {
      const path = requirement.path.trim();
      if (path === '') problems.push({ action: contract.action, problem: 'empty path' });
      if (requirement.why.trim() === '') {
        problems.push({ action: contract.action, problem: `${path}: no reason given` });
      }
      if (seen.has(path)) {
        problems.push({ action: contract.action, problem: `duplicate path ${path}` });
      }
      seen.add(path);
    }
  }
  return problems;
}

/** A timestamp is zoned when it ends in `Z` or a numeric offset. */
const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/;

/** An absolute IRI: a scheme, then anything without whitespace. */
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/;

/** The payload as a record, or an empty one. An array is not a record: it has no fields. */
function fieldsOf(payload: unknown): Readonly<Record<string, unknown>> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {};
  return payload as Readonly<Record<string, unknown>>;
}

/**
 * Whether one value satisfies one requirement, and if not, why.
 *
 * The order of the tests is the order of the repair: kind, then presence, then emptiness, then the
 * domain rule. A `null` field is absent, not wrong-typed -- `JSON.stringify({ a: undefined })` and
 * `{"a":null}` reach the same place from different producers, and only one of them means "wrong type".
 */
function checkText(value: unknown): ContractReason | null {
  if (typeof value !== 'string') return 'wrong-type';
  return value.trim() === '' ? 'empty-field' : null;
}

function checkList(value: unknown): ContractReason | null {
  if (!Array.isArray(value)) return 'wrong-type';
  return value.length === 0 ? 'empty-field' : null;
}

function checkTimestamp(value: unknown): ContractReason | null {
  if (typeof value !== 'string') return 'wrong-type';
  // Parseable first, then zoned: an unparseable stamp is refused as malformed before its missing
  // offset is mentioned, because the offset is not what is wrong with it.
  if (Number.isNaN(Date.parse(value))) return 'malformed-timestamp';
  return ZONED.test(value) ? null : 'unzoned-timestamp';
}

function checkIri(value: unknown): ContractReason | null {
  if (typeof value !== 'string') return 'wrong-type';
  return ABSOLUTE_IRI.test(value) ? null : 'not-an-iri';
}

/**
 * The four checks, as a total map.
 *
 * A `switch` with a `default: throw` would be the same behaviour and would carry an unreachable
 * branch that no test can enter and no reader can trust -- the shape `approval.ts` deleted one of.
 * A `Record<RequirementKind, ...>` gets the same guarantee from the compiler: a fifth kind fails to
 * compile until its checker exists, and there is no branch left to be dead.
 */
const CHECKERS: Readonly<Record<RequirementKind, (value: unknown) => ContractReason | null>> =
  Object.freeze({ text: checkText, list: checkList, timestamp: checkTimestamp, iri: checkIri });

function checkOne(value: unknown, requirement: KernelRequirement): ContractReason | null {
  // `null` is absent, not wrong-typed: `{"a":null}` and a missing key reach the same place from
  // different producers, and only one of them means "the wrong type".
  if (value === undefined || value === null) return 'missing-field';
  return CHECKERS[requirement.kind](value);
}

/**
 * Check one attempt against its action's contract.
 *
 * Takes `action: string` rather than `KernelAction` deliberately: a producer is typed, a *log* is
 * JSON, and an audit reader replays what was attempted. Accepting the closed type here would move the
 * runtime check out of the one place that can report it.
 */
export function checkAction(action: string, payload: unknown): ContractVerdict {
  // `Object.hasOwn`, not a bare lookup: `ACTION_CONTRACTS['toString']` is inherited from
  // `Object.prototype`, so a payload that merely named the wrong action would iterate a function and
  // throw instead of being refused.
  const contract = Object.hasOwn(ACTION_CONTRACTS, action)
    ? ACTION_CONTRACTS[action as KernelAction]
    : undefined;
  if (contract === undefined) {
    return {
      ok: false,
      violations: [
        {
          reason: 'unknown-action',
          path: null,
          detail: `${action}: ${REASON_MEANING['unknown-action']}`,
        },
      ],
    };
  }
  const fields = fieldsOf(payload);
  // Narrowed to `path: string` so the sort below needs no null handling: every entry in this list
  // came from a requirement, and a requirement has a path.
  const found: { reason: ContractReason; path: string; detail: string }[] = [];
  for (const requirement of contract) {
    const reason = checkOne(fields[requirement.path], requirement);
    if (reason !== null) {
      // One sentence shape for every field-level refusal: what is wrong, then why the field exists.
      // Two shapes is how a log ends up with half its lines unreadable.
      found.push({
        reason,
        path: requirement.path,
        detail: `${requirement.path}: ${REASON_MEANING[reason]}. ${requirement.why}`,
      });
    }
  }
  if (found.length === 0) return { ok: true };
  // Sorted by path so two payloads with the same defect in a different key order produce the same
  // verdict, and so a reader sees the fields in the order a form would print them.
  found.sort((a, b) => codePointCompare(a.path, b.path));
  return { ok: false, violations: Object.freeze(found) };
}

/**
 * The digest of a ledger's first record, and the value a chain starts from.
 *
 * Sixty-four zeros rather than the digest of the empty string: a chain whose genesis is
 * indistinguishable from a record's digest would let a ledger that dropped its first record verify.
 */
export const GENESIS = '0'.repeat(64);

/** What an attempt left behind, whether or not it was allowed. */
export type AuditEntry = {
  /** The action as attempted, which may be one the contract does not define. */
  readonly action: string;
  readonly actor: string;
  readonly at: string;
  /** Empty when the attempt was accepted. Never empty when it was refused. */
  readonly violations: readonly ContractViolation[];
};

/** One line of the chain. */
export type AuditRecord = AuditEntry & {
  readonly sequence: number;
  readonly previous: string;
  readonly digest: string;
};

/** The log. Immutable; `append` returns a new one that shares the old records. */
export type AuditLedger = {
  readonly records: readonly AuditRecord[];
  /** The digest of the last record, so a truncation is visible without counting. */
  readonly head: string;
};

/** The empty log, whose head is genesis. */
export const EMPTY_LEDGER: AuditLedger = Object.freeze({
  records: Object.freeze([]),
  head: GENESIS,
});

/** The digest of one record body, chained to its predecessor. */
function digestOf(record: Omit<AuditRecord, 'digest'>): string {
  return sha256Hex(canonicalJson(record));
}

/** Append one attempt, keeping every earlier record by reference rather than by value. */
export function append(ledger: AuditLedger, entry: AuditEntry): AuditLedger {
  const body = {
    sequence: ledger.records.length + 1,
    previous: ledger.head,
    action: entry.action,
    actor: entry.actor,
    at: entry.at,
    // Copied and frozen: an entry the caller kept a handle on must not be able to edit history after
    // the fact. A digest over a live array would verify against whatever that array holds later.
    violations: Object.freeze([...entry.violations]),
  };
  const record: AuditRecord = Object.freeze({ ...body, digest: digestOf(body) });
  return Object.freeze({
    records: Object.freeze([...ledger.records, record]),
    head: record.digest,
  });
}

/** What `verifyLedger` can find. `index` is null when the fault is the ledger's head. */
export type LedgerVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly index: number | null;
      readonly reason: 'sequence-gap' | 'broken-chain' | 'digest-mismatch' | 'head-mismatch';
    };

/**
 * Recompute the chain.
 *
 * Four checks, and the order is the order of increasing subtlety: a gap means a record was removed, a
 * broken pointer means a chain was rewritten, a digest mismatch means a body was edited, and a head
 * mismatch means the tail was truncated without touching what is left. The first index at fault is
 * reported, because "record 3" is actionable and "the log is invalid" is not.
 */
export function verifyLedger(ledger: AuditLedger): LedgerVerdict {
  let previous = GENESIS;
  for (const [index, record] of ledger.records.entries()) {
    if (record.sequence !== index + 1) return { ok: false, index, reason: 'sequence-gap' };
    if (record.previous !== previous) return { ok: false, index, reason: 'broken-chain' };
    const { digest, ...body } = record;
    if (digestOf(body) !== digest) return { ok: false, index, reason: 'digest-mismatch' };
    previous = digest;
  }
  if (ledger.head !== previous) return { ok: false, index: null, reason: 'head-mismatch' };
  return { ok: true };
}

/** The outcome of one governed attempt: the verdict, and the log that now contains it. */
export type AttemptOutcome = {
  readonly verdict: ContractVerdict;
  readonly ledger: AuditLedger;
};

/**
 * Check an attempt and record it, in that order, in one call.
 *
 * The refusal is recorded *before* it is returned, which is the property that makes the log useful:
 * a caller that throws on a refusal still leaves a line, and an operator can answer "why was this not
 * written" from the log alone.
 */
export function recordAttempt(
  ledger: AuditLedger,
  attempt: {
    readonly action: string;
    readonly payload: unknown;
    readonly actor: string;
    readonly at: string;
  },
): AttemptOutcome {
  const verdict = checkAction(attempt.action, attempt.payload);
  const entry: AuditEntry = {
    action: attempt.action,
    actor: attempt.actor,
    at: attempt.at,
    violations: verdict.ok ? Object.freeze([]) : verdict.violations,
  };
  return { verdict, ledger: append(ledger, entry) };
}
