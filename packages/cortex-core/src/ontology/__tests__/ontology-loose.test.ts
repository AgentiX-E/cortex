import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical.js';
import { validateRecords, type Schema } from '../schema.js';
import { LOOSE_RULES, REPAIR_MEANING, normaliseLoose, type LooseRule } from '../loose.js';

const SCHEMA: Schema = {
  name: 'ComponentProposal',
  prefixes: ['https://example.test/'],
  slots: [
    { name: 'id', range: 'iri', required: true, identifier: true },
    { name: 'label', range: 'string', required: true },
    { name: 'criticality', range: 'integer', min: 1, max: 5 },
    { name: 'state', range: 'string', valueSet: ['active', 'retired'] },
    { name: 'tags', range: 'string', multivalued: true, valueSet: ['core', 'edge'] },
  ],
};

const GOOD = { id: 'https://example.test/A', label: 'A', criticality: 3, state: 'active' };

describe('a clean proposal is passed through with an empty trail', () => {
  it('returns the records unchanged and records nothing', () => {
    const reading = normaliseLoose([GOOD], SCHEMA);
    expect(reading).toEqual({
      ok: true,
      records: [GOOD],
      repairs: [],
      externalProposal: true,
    });
  });

  it('keeps the flag true even when nothing was repaired, because it is about provenance', () => {
    // The trap this asserts against: reading `repairs.length === 0` as "this came from inside".
    // A clean external proposal and an internal one are still different things.
    const reading = normaliseLoose([GOOD], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.externalProposal).toBe(true);
  });

  it('does not mutate the payload it was given', () => {
    const input = [{ id: ' https://example.test/A ', label: 'A', criticality: '3' }];
    const before = canonicalJson(input);
    normaliseLoose(input, SCHEMA);
    expect(canonicalJson(input)).toBe(before);
  });
});

describe('every repair is recorded, with what it changed (O-57)', () => {
  it('records a numeric string converted to a number', () => {
    const reading = normaliseLoose([{ ...GOOD, criticality: '4' }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      { path: '$[0].criticality', rule: 'numeric-string', from: '4', to: 4 },
    ]);
  });

  it('records whitespace trimmed from a string and from an IRI', () => {
    const reading = normaliseLoose(
      [{ ...GOOD, id: ' https://example.test/A ', label: ' A ' }],
      SCHEMA,
    );
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      {
        path: '$[0].id',
        rule: 'trim',
        from: ' https://example.test/A ',
        to: 'https://example.test/A',
      },
      { path: '$[0].label', rule: 'trim', from: ' A ', to: 'A' },
    ]);
  });

  it('records a scalar folded into a list for a multivalued slot', () => {
    const reading = normaliseLoose([{ ...GOOD, tags: 'core' }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      { path: '$[0].tags', rule: 'scalar-to-list', from: 'core', to: ['core'] },
    ]);
    expect(reading.records).toEqual([{ ...GOOD, tags: ['core'] }]);
  });

  it('records a case-fold onto the declared member, and only when the case is unambiguous', () => {
    const reading = normaliseLoose([{ ...GOOD, state: 'ACTIVE' }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      { path: '$[0].state', rule: 'case-fold-enum', from: 'ACTIVE', to: 'active' },
    ]);
  });

  it('refuses to fold when two members differ only by case, rather than picking one', () => {
    const ambiguous: Schema = {
      name: 'Ambiguous',
      slots: [{ name: 'state', range: 'string', valueSet: ['Active', 'active'] }],
    };
    const reading = normaliseLoose([{ state: 'ACTIVE' }], ambiguous);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    expect(reading.records).toEqual([{ state: 'ACTIVE' }]);
  });

  it('records a null removed for an optional slot, because null is a value and absence is not', () => {
    const reading = normaliseLoose([{ ...GOOD, state: null }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      { path: '$[0].state', rule: 'null-to-absent', from: null, to: undefined },
    ]);
    expect(Object.keys((reading.records[0] ?? {}) as object)).toEqual([
      'id',
      'label',
      'criticality',
    ]);
  });
});

describe('the repairs that only a closer reading reaches', () => {
  it('leaves a non-numeric string in a numeric slot, because "high" has no number in it', () => {
    const reading = normaliseLoose([{ ...GOOD, criticality: 'high' }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    expect(validateRecords(SCHEMA, reading.records).ok).toBe(false);
  });

  it('leaves "3.5" in an integer slot, because converting it would admit a fraction', () => {
    const reading = normaliseLoose([{ ...GOOD, criticality: '3.5' }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    expect(validateRecords(SCHEMA, reading.records).ok).toBe(false);
  });

  it('leaves a null in a required slot, because deleting it would hide the fact that it is absent', () => {
    const reading = normaliseLoose([{ ...GOOD, id: null }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    const violations = validateRecords(SCHEMA, reading.records);
    expect(violations.ok).toBe(false);
    if (violations.ok) return;
    expect(violations.violations[0]).toMatchObject({ path: '$[0].id', rule: 'missing-required' });
  });

  it('repairs an element of a list that was already a list, and keeps the list a list', () => {
    const reading = normaliseLoose([{ ...GOOD, tags: [' core '] }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([
      { path: '$[0].tags[0]', rule: 'trim', from: ' core ', to: 'core' },
    ]);
    expect(reading.records).toEqual([{ ...GOOD, tags: ['core'] }]);
  });

  it('leaves a correct list untouched, so a clean record is handed back as it arrived', () => {
    const clean = { ...GOOD, tags: ['core', 'edge'] };
    const reading = normaliseLoose([clean], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    expect(reading.records[0]).toBe(clean);
  });

  it('refuses a null root, and says so in the noun a reader can act on', () => {
    const reading = normaliseLoose(null, SCHEMA);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.detail).toContain('null');
  });
});

describe('the wrapper shapes a model emits', () => {
  it('unwraps a single-key object whose value is the list', () => {
    const reading = normaliseLoose({ components: [GOOD] }, SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.records).toEqual([GOOD]);
    expect(reading.repairs).toEqual([
      {
        path: '$.components',
        rule: 'unwrap-single-key',
        from: { components: [GOOD] },
        to: [GOOD],
      },
    ]);
  });

  it('wraps a lone record, because one component is still a proposal', () => {
    const reading = normaliseLoose(GOOD, SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.records).toEqual([GOOD]);
    expect(reading.repairs).toEqual([
      { path: '$', rule: 'wrap-single-record', from: GOOD, to: [GOOD] },
    ]);
  });

  it('refuses a value that cannot be a proposal at all, instead of reading it as zero records', () => {
    const reading = normaliseLoose('no components', SCHEMA);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('not-proposable');
    expect(reading.detail).toContain('string');
    // Refused, and still an external proposal: the provenance does not change with the verdict.
    expect(reading.externalProposal).toBe(true);
  });

  it('refuses a lone array element that is not a record, at its index', () => {
    const reading = normaliseLoose(['nope'], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading to leave it to validation');
    // Normalisation does not decide whether a record is valid; it only makes the shape readable.
    expect(reading.records).toEqual(['nope']);
    expect(reading.repairs).toEqual([]);
  });
});

describe('repair is what makes validation pass (O-56 + O-57 together)', () => {
  it('turns a held proposal into an accepted one, and says what it changed', () => {
    const proposal = {
      components: [{ id: ' https://example.test/A ', label: 'A', criticality: '3' }],
    };
    expect(validateRecords(SCHEMA, proposal).ok).toBe(false);
    const reading = normaliseLoose(proposal, SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    const verdict = validateRecords(SCHEMA, reading.records);
    expect(verdict.ok).toBe(true);
    expect(reading.repairs.map((repair) => repair.rule)).toEqual([
      'unwrap-single-key',
      'trim',
      'numeric-string',
    ]);
  });

  it('leaves a defect no repair can fix to validation, rather than inventing a value', () => {
    // `criticality: 9` is out of range. A normaliser that clamped it would be writing the proposal.
    const reading = normaliseLoose([{ ...GOOD, criticality: 9 }], SCHEMA);
    if (!reading.ok) throw new Error('expected a reading');
    expect(reading.repairs).toEqual([]);
    expect(validateRecords(SCHEMA, reading.records).ok).toBe(false);
  });

  it('is idempotent: normalising a reading changes nothing and records nothing', () => {
    const first = normaliseLoose(
      { components: [{ id: ' https://example.test/A ', label: 'A', criticality: '3' }] },
      SCHEMA,
    );
    if (!first.ok) throw new Error('expected a reading');
    const second = normaliseLoose(first.records, SCHEMA);
    if (!second.ok) throw new Error('expected a reading');
    expect(second.repairs).toEqual([]);
    expect(canonicalJson(second.records)).toBe(canonicalJson(first.records));
  });
});

describe('the rule set is closed and every rule is reachable', () => {
  it('derives the list from the meaning map', () => {
    expect([...LOOSE_RULES].sort()).toEqual(Object.keys(REPAIR_MEANING).sort());
    for (const rule of LOOSE_RULES) expect(REPAIR_MEANING[rule].trim()).not.toBe('');
  });

  it('reaches every rule, so no rule is a sentence about a repair nothing performs', () => {
    const reproducers: readonly (readonly [LooseRule, unknown])[] = [
      ['unwrap-single-key', { components: [GOOD] }],
      ['wrap-single-record', GOOD],
      ['null-to-absent', [{ ...GOOD, state: null }]],
      ['scalar-to-list', [{ ...GOOD, tags: 'core' }]],
      ['numeric-string', [{ ...GOOD, criticality: '3' }]],
      ['trim', [{ ...GOOD, label: ' A ' }]],
      ['case-fold-enum', [{ ...GOOD, state: 'Active' }]],
    ];
    const reached = new Set<LooseRule>();
    for (const [rule, payload] of reproducers) {
      const reading = normaliseLoose(payload, SCHEMA);
      expect(reading.ok, rule).toBe(true);
      if (!reading.ok) continue;
      expect(
        reading.repairs.map((repair) => repair.rule),
        rule,
      ).toContain(rule);
    }
    for (const [, payload] of reproducers) {
      const reading = normaliseLoose(payload, SCHEMA);
      if (!reading.ok) continue;
      for (const repair of reading.repairs) reached.add(repair.rule);
    }
    expect([...reached].sort()).toEqual([...LOOSE_RULES].sort());
  });

  it('produces only declared rules over a spread of payload shapes', () => {
    const payloads: readonly unknown[] = [
      [GOOD],
      GOOD,
      { components: [GOOD] },
      [{ ...GOOD, criticality: '3', label: ' A ', tags: 'core', state: 'Active' }],
      [{ ...GOOD, state: null }],
      ['nope'],
      [],
    ];
    for (const payload of payloads) {
      const reading = normaliseLoose(payload, SCHEMA);
      if (!reading.ok) continue;
      for (const repair of reading.repairs) expect(LOOSE_RULES).toContain(repair.rule);
    }
  });
});
