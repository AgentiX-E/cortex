import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical.js';
import {
  ACTION_CONTRACTS,
  CONTRACT_REASONS,
  EMPTY_LEDGER,
  GENESIS,
  KERNEL_ACTIONS,
  REASON_MEANING,
  append,
  checkAction,
  recordAttempt,
  validateContracts,
  verifyLedger,
  type ContractReason,
  type ContractVerdict,
  type ContractViolation,
  type KernelAction,
} from '../contract.js';

const ZONED = '2026-12-13T10:00:00+08:00';

/** A payload that satisfies every requirement of `remember`. */
const GOOD_REMEMBER = { text: 'the deploy moved to eu-west-3', observedAt: ZONED };

describe('the action table is the type (O-42)', () => {
  it('has a contract for every action the type can name, and no others', () => {
    // `ACTION_CONTRACTS` is typed `Record<KernelAction, ...>`, so a new action fails to compile
    // without a contract. This asserts the runtime side of that: iteration sees exactly the type.
    expect([...KERNEL_ACTIONS].sort()).toEqual([...Object.keys(ACTION_CONTRACTS)].sort());
    expect(KERNEL_ACTIONS).toContain('abstain');
  });

  it('passes its own integrity check, including the uniqueness of a path within an action', () => {
    expect(validateContracts()).toEqual([]);
  });

  it('refuses a contract with an empty path, because a refusal that names nothing is prose', () => {
    const problems = validateContracts([
      { action: 'remember', requires: [{ path: '  ', kind: 'text', why: 'x' }] },
    ]);
    expect(problems.map((problem) => problem.problem)).toEqual(['empty path']);
  });

  it('refuses two requirements on one path, because a violation could then name two fields', () => {
    const problems = validateContracts([
      {
        action: 'remember',
        requires: [
          { path: 'text', kind: 'text', why: 'a' },
          { path: 'text', kind: 'list', why: 'b' },
        ],
      },
    ]);
    expect(problems.map((problem) => problem.problem)).toEqual(['duplicate path text']);
  });

  it('refuses an action with no requirements, because that action accepts anything', () => {
    const problems = validateContracts([{ action: 'remember', requires: [] }]);
    expect(problems.map((problem) => problem.problem)).toEqual(['no requirements']);
  });

  it('refuses a requirement with no reason, because the operator reads that sentence', () => {
    const problems = validateContracts([
      { action: 'remember', requires: [{ path: 'text', kind: 'text', why: ' ' }] },
    ]);
    expect(problems.map((problem) => problem.problem)).toEqual(['text: no reason given']);
  });
});

describe('a satisfied payload passes (O-42)', () => {
  it('accepts a write that names its text and its instant', () => {
    expect(checkAction('remember', GOOD_REMEMBER)).toEqual({ ok: true });
  });

  it('accepts an abstention that names its question and its reason', () => {
    expect(
      checkAction('abstain', {
        question: 'when did the deploy move',
        reason: 'no turn mentions it',
      }),
    ).toEqual({ ok: true });
  });

  it('accepts an answer that names its question and carries evidence', () => {
    expect(
      checkAction('answer', { question: 'when did the deploy move', evidence: ['t-12'] }),
    ).toEqual({ ok: true });
  });
});

describe('a refusal names the field and the reason (O-42)', () => {
  const violationsOf = (action: string, payload: unknown) => {
    const verdict = checkAction(action, payload);
    if (verdict.ok) throw new Error(`${action} unexpectedly passed`);
    return verdict.violations;
  };

  it('reports every missing requirement, not just the first', () => {
    // "All-required" is a policy about the report, not about the loop: a caller that is told one
    // field at a time fixes a payload one round-trip at a time.
    const violations = violationsOf('remember', {});
    expect(violations.map((violation) => violation.path)).toEqual(['observedAt', 'text']);
    expect(violations.every((violation) => violation.reason === 'missing-field')).toBe(true);
  });

  it('names the field path inside the detail, so a log line is actionable without the code', () => {
    const [violation] = violationsOf('remember', { observedAt: ZONED });
    expect(violation?.detail).toContain('text');
    expect(violation?.detail).toContain(ACTION_CONTRACTS.remember[0]!.why);
  });

  it('separates an absent field from an empty one, because the repairs differ', () => {
    expect(violationsOf('remember', { text: '', observedAt: ZONED })[0]).toMatchObject({
      path: 'text',
      reason: 'empty-field',
    });
    expect(violationsOf('remember', { text: '   ', observedAt: ZONED })[0]).toMatchObject({
      path: 'text',
      reason: 'empty-field',
    });
  });

  it('treats an empty evidence list as empty evidence, and says what to do instead', () => {
    const [violation] = violationsOf('answer', { question: 'q', evidence: [] });
    expect(violation).toMatchObject({ path: 'evidence', reason: 'empty-field' });
    // The product rule, in the sentence the operator will read: no evidence is not a weak answer.
    expect(violation?.detail).toContain('abstain');
  });

  it('separates a wrong kind from an empty value, because a producer sends one or the other', () => {
    expect(violationsOf('remember', { text: 3, observedAt: ZONED })[0]).toMatchObject({
      path: 'text',
      reason: 'wrong-type',
    });
    expect(violationsOf('answer', { question: 'q', evidence: 't-1' })[0]).toMatchObject({
      path: 'evidence',
      reason: 'wrong-type',
    });
    expect(violationsOf('forget', { target: 3, reason: 'stale' })[0]).toMatchObject({
      path: 'target',
      reason: 'wrong-type',
    });
  });

  it('refuses a timestamp that carries no offset, rather than reading it in the host zone', () => {
    const [violation] = violationsOf('remember', { text: 'x', observedAt: '2026-12-13T10:00:00' });
    expect(violation).toMatchObject({ path: 'observedAt', reason: 'unzoned-timestamp' });
  });

  it('separates a malformed stamp from an unzoned one, because one fix is not the other', () => {
    // `2026-13-45T10:00:00Z` is zoned and is still not a date: telling the caller to add an offset
    // would send them to fix the half that is already right.
    const [violation] = violationsOf('remember', { text: 'x', observedAt: '2026-13-45T10:00:00Z' });
    expect(violation).toMatchObject({ path: 'observedAt', reason: 'malformed-timestamp' });
  });

  it('accepts a UTC stamp and a negative offset, not only the one offset we write in tests', () => {
    for (const stamp of ['2026-12-13T02:00:00Z', '2026-12-12T21:00:00-05:00']) {
      expect(checkAction('remember', { text: 'x', observedAt: stamp }), stamp).toEqual({
        ok: true,
      });
    }
  });

  it('refuses an identity that is not an IRI', () => {
    const [violation] = violationsOf('recall', { subject: 'Person', asOf: ZONED });
    expect(violation).toMatchObject({ path: 'subject', reason: 'not-an-iri' });
  });

  it('accepts any absolute IRI scheme, not only https', () => {
    for (const subject of [
      'https://example.test/Person',
      'urn:isbn:0451450523',
      'mailto:x@y.test',
    ]) {
      expect(checkAction('recall', { subject, asOf: ZONED }), subject).toEqual({ ok: true });
    }
  });

  it('refuses an action the table does not define, and names no field for it', () => {
    const violations = violationsOf('forget-everything', {});
    expect(violations).toEqual([
      {
        reason: 'unknown-action',
        path: null,
        detail: expect.stringContaining('forget-everything'),
      },
    ]);
  });

  it('refuses an action named like an Object prototype method, instead of throwing', () => {
    // `ACTION_CONTRACTS['toString']` is a function inherited from `Object.prototype`, so a lookup
    // that trusted `=== undefined` would try to iterate it and take the kernel down with a payload
    // that merely named the wrong action.
    for (const action of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(checkAction(action, { text: 'x' }), action).toEqual({
        ok: false,
        violations: [expect.objectContaining({ reason: 'unknown-action', path: null })],
      });
    }
  });

  it('reports a null payload as five missing fields rather than throwing', () => {
    expect(violationsOf('remember', null).map((violation) => violation.reason)).toEqual([
      'missing-field',
      'missing-field',
    ]);
  });

  it('refuses an array where the contract expects a record, because an array has no fields', () => {
    expect(violationsOf('remember', [GOOD_REMEMBER]).map((violation) => violation.path)).toEqual([
      'observedAt',
      'text',
    ]);
  });
});

describe('the reason enum is closed and every member is reachable (O-43)', () => {
  it('derives the list from the meaning map, so the two cannot disagree', () => {
    expect([...CONTRACT_REASONS].sort()).toEqual(Object.keys(REASON_MEANING).sort());
    for (const reason of CONTRACT_REASONS) expect(REASON_MEANING[reason].trim()).not.toBe('');
  });

  it('produces only members of the enum, over every action and every payload shape', () => {
    const payloads: readonly unknown[] = [
      null,
      [],
      {},
      {
        text: '',
        observedAt: '',
        subject: '',
        asOf: '',
        question: '',
        evidence: [],
        reason: '',
        target: '',
      },
      { text: 1, observedAt: 2, evidence: 'not a list' },
      GOOD_REMEMBER,
    ];
    const produced = new Set<string>();
    for (const action of [...KERNEL_ACTIONS, 'not-an-action']) {
      for (const payload of payloads) {
        const verdict = checkAction(action, payload);
        if (verdict.ok) continue;
        for (const violation of verdict.violations) produced.add(violation.reason);
      }
    }
    for (const reason of produced) expect(CONTRACT_REASONS).toContain(reason as ContractReason);
  });

  it('reaches every member, so no member is a reason nothing can produce', () => {
    // A closed enum with an unreachable member is a claim about a code path that does not exist. Each
    // row is the smallest payload that earns that reason, and the set equality is the proof.
    const reproducers: readonly (readonly [ContractReason, ContractVerdict])[] = [
      ['unknown-action', checkAction('explode', {})],
      ['missing-field', checkAction('remember', {})],
      ['wrong-type', checkAction('remember', { text: 3, observedAt: ZONED })],
      ['empty-field', checkAction('remember', { text: ' ', observedAt: ZONED })],
      [
        'unzoned-timestamp',
        checkAction('remember', { text: 'x', observedAt: '2026-12-13T10:00:00' }),
      ],
      [
        'malformed-timestamp',
        checkAction('remember', { text: 'x', observedAt: '2026-13-45T10:00:00Z' }),
      ],
      ['not-an-iri', checkAction('recall', { subject: 'Person', asOf: ZONED })],
    ];
    const reached = new Set<ContractReason>();
    for (const [reason, verdict] of reproducers) {
      expect(verdict.ok, reason).toBe(false);
      if (verdict.ok) continue;
      expect(
        verdict.violations.some((violation) => violation.reason === reason),
        reason,
      ).toBe(true);
      for (const violation of verdict.violations) reached.add(violation.reason);
    }
    expect([...reached].sort()).toEqual([...CONTRACT_REASONS].sort());
  });
});

describe('the audit ledger is append-only (O-44)', () => {
  const accepted = { action: 'remember', actor: 'writer', at: ZONED, violations: [] };
  const refused = {
    action: 'answer',
    actor: 'reader',
    at: ZONED,
    violations: [{ reason: 'empty-field' as const, path: 'evidence', detail: 'evidence: none' }],
  };

  it('leaves the existing prefix byte-identical, and shares its records rather than copying them', () => {
    const first = append(EMPTY_LEDGER, accepted);
    const second = append(first, refused);
    // Byte-identical: the canonical form of the prefix is the canonical form it had.
    expect(canonicalJson(second.records.slice(0, first.records.length))).toBe(
      canonicalJson(first.records),
    );
    // And identical as values: a copy that merely serialised the same would pass the line above.
    expect(second.records[0]).toBe(first.records[0]);
    expect(first.records).toHaveLength(1);
    expect(Object.isFrozen(second.records)).toBe(true);
  });

  it('starts from genesis, so a first append is distinguishable from an untampered continuation', () => {
    const ledger = append(EMPTY_LEDGER, accepted);
    expect(ledger.records[0]?.previous).toBe(GENESIS);
    expect(EMPTY_LEDGER.records).toEqual([]);
    expect(verifyLedger(EMPTY_LEDGER)).toEqual({ ok: true });
  });

  it('records a refusal as faithfully as an acceptance, because a silent refusal is not auditable', () => {
    const ledger = append(append(EMPTY_LEDGER, accepted), refused);
    expect(ledger.records.map((record) => record.sequence)).toEqual([1, 2]);
    expect(ledger.records[1]?.violations).toEqual(refused.violations);
    expect(verifyLedger(ledger)).toEqual({ ok: true });
  });

  it('catches an edit that keeps every sequence number, because the digest chains', () => {
    const ledger = append(append(EMPTY_LEDGER, accepted), refused);
    const forged = {
      ...ledger,
      records: [ledger.records[0]!, { ...ledger.records[1]!, actor: 'someone-else' }],
    };
    expect(verifyLedger(forged)).toEqual({ ok: false, index: 1, reason: 'digest-mismatch' });
  });

  it('catches a deletion that renumbers the tail', () => {
    const ledger = append(append(append(EMPTY_LEDGER, accepted), refused), accepted);
    const shortened = { ...ledger, records: [ledger.records[0]!, ledger.records[2]!] };
    expect(verifyLedger(shortened)).toEqual({ ok: false, index: 1, reason: 'sequence-gap' });
  });

  it('catches a rewritten chain pointer even when every digest is internally consistent', () => {
    const ledger = append(append(EMPTY_LEDGER, accepted), refused);
    const forged = {
      ...ledger,
      records: [ledger.records[0]!, { ...ledger.records[1]!, previous: GENESIS }],
    };
    expect(verifyLedger(forged)).toEqual({ ok: false, index: 1, reason: 'broken-chain' });
  });

  it('catches a head that is not the last digest, which is the truncation a reader would not see', () => {
    const ledger = append(EMPTY_LEDGER, accepted);
    expect(verifyLedger({ ...ledger, head: GENESIS })).toEqual({
      ok: false,
      index: null,
      reason: 'head-mismatch',
    });
  });

  it('cannot be edited through the entry it was handed, because history is a copy', () => {
    const violations: ContractViolation[] = [
      { reason: 'empty-field', path: 'evidence', detail: 'evidence: none' },
    ];
    const ledger = append(EMPTY_LEDGER, { action: 'answer', actor: 'r', at: ZONED, violations });
    violations.push({ reason: 'missing-field', path: 'x', detail: 'x' });
    expect(ledger.records[0]?.violations).toHaveLength(1);
    expect(verifyLedger(ledger)).toEqual({ ok: true });
  });

  it('is deterministic: the same sequence built twice is byte-identical', () => {
    const build = () => append(append(EMPTY_LEDGER, accepted), refused);
    expect(canonicalJson(build())).toBe(canonicalJson(build()));
  });
});

describe('one call checks and records (O-42 + O-44)', () => {
  it('accepts, and the ledger grows by exactly one record', () => {
    const outcome = recordAttempt(EMPTY_LEDGER, {
      action: 'remember',
      payload: GOOD_REMEMBER,
      actor: 'writer',
      at: ZONED,
    });
    expect(outcome.verdict).toEqual({ ok: true });
    expect(outcome.ledger.records).toHaveLength(1);
    expect(outcome.ledger.records[0]?.violations).toEqual([]);
    expect(verifyLedger(outcome.ledger)).toEqual({ ok: true });
  });

  it('refuses, and logs the refusal with the field the caller has to fix', () => {
    const outcome = recordAttempt(EMPTY_LEDGER, {
      action: 'answer',
      payload: { question: 'q', evidence: [] },
      actor: 'reader',
      at: ZONED,
    });
    expect(outcome.verdict.ok).toBe(false);
    expect(outcome.ledger.records[0]?.violations).toEqual([
      expect.objectContaining({ reason: 'empty-field', path: 'evidence' }),
    ]);
  });

  it('records an unknown action verbatim, so the log says what was attempted', () => {
    const outcome = recordAttempt(EMPTY_LEDGER, {
      action: 'explode',
      payload: {},
      actor: 'reader',
      at: ZONED,
    });
    expect(outcome.ledger.records[0]?.action).toBe('explode');
    expect(outcome.ledger.records[0]?.violations[0]?.reason).toBe('unknown-action');
  });
});

describe('the contract is the product rule, not a schema', () => {
  it('requires evidence for an answer and a reason for an abstention, from the same five actions', () => {
    // The two halves of "answer vs never answer", asserted as the asymmetry that makes them different
    // actions rather than a flag: what they require is not the same field set.
    const answer = checkAction('answer', { question: 'q', reason: 'because I say so' });
    const abstain = checkAction('abstain', { question: 'q', evidence: ['t-1'] });
    expect(answer.ok).toBe(false);
    expect(abstain.ok).toBe(false);
    if (answer.ok || abstain.ok) return;
    expect(answer.violations.map((violation) => violation.path)).toEqual(['evidence']);
    expect(abstain.violations.map((violation) => violation.path)).toEqual(['reason']);
  });

  it('names the write instant, so two writes to one memory can be ordered', () => {
    const forget = ACTION_CONTRACTS.forget.map((requirement) => requirement.path);
    expect(forget).toContain('reason');
    expect(ACTION_CONTRACTS.remember.map((requirement) => requirement.kind)).toContain('timestamp');
  });

  const actions: readonly KernelAction[] = ['remember', 'forget', 'recall', 'answer', 'abstain'];
  it('has five actions, each with at least one requirement', () => {
    expect([...KERNEL_ACTIONS].sort()).toEqual([...actions].sort());
    for (const action of actions) expect(ACTION_CONTRACTS[action].length).toBeGreaterThan(0);
  });
});
