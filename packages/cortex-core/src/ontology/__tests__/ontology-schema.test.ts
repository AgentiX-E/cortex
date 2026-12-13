import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical.js';
import {
  SCHEMA_RULES,
  admitRecords,
  validateRecords,
  validateSchema,
  type Schema,
} from '../schema.js';

const SCHEMA: Schema = {
  name: 'ComponentProposal',
  prefixes: ['https://schema.org/', 'https://example.test/'],
  slots: [
    { name: 'id', range: 'iri', required: true, identifier: true },
    { name: 'label', range: 'string', required: true },
    { name: 'criticality', range: 'integer', min: 1, max: 5 },
    { name: 'state', range: 'string', valueSet: ['active', 'retired'] },
    { name: 'tags', range: 'string', multivalued: true, valueSet: ['core', 'edge'] },
    { name: 'dependsOn', range: 'iri', multivalued: true },
  ],
};

const GOOD = {
  id: 'https://example.test/PaymentService',
  label: 'Payment service',
  criticality: 3,
  state: 'active',
  tags: ['core'],
  dependsOn: ['https://example.test/Postgres'],
};

const violationsOf = (schema: Schema, records: unknown) => {
  const verdict = validateRecords(schema, records);
  if (verdict.ok) throw new Error('expected a refusal');
  return verdict.violations;
};

describe('a proposal that satisfies its schema is accepted', () => {
  it('accepts a batch and returns the records it read', () => {
    const verdict = validateRecords(SCHEMA, [GOOD, { ...GOOD, label: 'Ledger' }]);
    expect(verdict).toEqual({ ok: true, records: [GOOD, { ...GOOD, label: 'Ledger' }] });
  });

  it('accepts a record that omits every optional slot', () => {
    expect(validateRecords(SCHEMA, [{ id: 'https://example.test/A', label: 'A' }]).ok).toBe(true);
  });

  it('postpones an empty optional list rather than refusing it', () => {
    expect(validateRecords(SCHEMA, [{ ...GOOD, tags: [] }]).ok).toBe(true);
  });
});

describe('every violation carries the field path the caller has to fix (O-56)', () => {
  it('names an absent required slot', () => {
    const [violation] = violationsOf(SCHEMA, [{ id: 'https://example.test/A' }]);
    expect(violation).toMatchObject({
      path: '$[0].label',
      rule: 'missing-required',
      slot: 'label',
    });
  });

  it('treats an empty list for a required slot as absent, because nothing is there', () => {
    const requiredList: Schema = {
      name: 'RequiredList',
      slots: [{ name: 'items', range: 'string', multivalued: true, required: true }],
    };
    expect(violationsOf(requiredList, [{ items: [] }])[0]).toMatchObject({
      path: '$[0].items',
      rule: 'missing-required',
    });
  });

  it('reads a null as absent, the same way it reads a missing key', () => {
    expect(violationsOf(SCHEMA, [{ ...GOOD, label: null }])[0]).toMatchObject({
      path: '$[0].label',
      rule: 'missing-required',
    });
    // And an optional slot set to null is simply absent, which is not a defect.
    expect(validateRecords(SCHEMA, [{ ...GOOD, criticality: null }]).ok).toBe(true);
  });

  it('names the element of a multivalued slot, not only the slot', () => {
    expect(violationsOf(SCHEMA, [{ ...GOOD, tags: ['core', 'middle'] }])[0]).toMatchObject({
      path: '$[0].tags[1]',
      rule: 'not-in-value-set',
    });
  });

  it('separates a wrong type from an out-of-range value', () => {
    const [wrongType] = violationsOf(SCHEMA, [{ ...GOOD, criticality: '3' }]);
    expect(wrongType).toMatchObject({ path: '$[0].criticality', rule: 'wrong-type' });
    const [outOfRange] = violationsOf(SCHEMA, [{ ...GOOD, criticality: 9 }]);
    expect(outOfRange).toMatchObject({ path: '$[0].criticality', rule: 'out-of-range' });
    expect(outOfRange?.detail).toContain('5');
  });

  it('refuses a fractional value in an integer slot, which JSON Schema would also do', () => {
    expect(violationsOf(SCHEMA, [{ ...GOOD, criticality: 3.5 }])[0]).toMatchObject({
      rule: 'wrong-type',
    });
  });

  it('refuses a non-finite number, which a JSON payload cannot carry but a caller can', () => {
    expect(
      violationsOf(SCHEMA, [{ ...GOOD, criticality: Number.POSITIVE_INFINITY }])[0],
    ).toMatchObject({ rule: 'wrong-type' });
  });

  it('refuses a bare value in a multivalued slot, because a list of one is a decision', () => {
    const [violation] = violationsOf(SCHEMA, [{ ...GOOD, tags: 'core' }]);
    expect(violation).toMatchObject({ path: '$[0].tags', rule: 'wrong-type' });
    expect(violation?.detail).toContain('list');
  });

  it('names a value outside the closed set, and lists the set', () => {
    const [violation] = violationsOf(SCHEMA, [{ ...GOOD, state: 'Running' }]);
    expect(violation).toMatchObject({ path: '$[0].state', rule: 'not-in-value-set' });
    expect(violation?.detail).toContain('active');
    expect(violation?.detail).toContain('retired');
  });

  it('names an array where a scalar belongs, because that is a wrapper a model emits', () => {
    const [violation] = violationsOf(SCHEMA, [{ ...GOOD, label: ['Payment service'] }]);
    expect(violation).toMatchObject({ path: '$[0].label', rule: 'wrong-type' });
    expect(violation?.detail).toContain('array');
  });

  it('separates a string that is not an IRI from a type error', () => {
    expect(violationsOf(SCHEMA, [{ ...GOOD, id: 'PaymentService' }])[0]).toMatchObject({
      path: '$[0].id',
      rule: 'not-an-iri',
    });
  });

  it('names a slot the schema does not define, rather than accepting a field nobody reads', () => {
    const [violation] = violationsOf(SCHEMA, [{ ...GOOD, confidence: 0.9 }]);
    expect(violation).toMatchObject({ path: '$[0].confidence', rule: 'unknown-slot' });
  });
});

describe('the prefix whitelist is declared once and enforced per identifier (O-59)', () => {
  it('holds an identifier whose prefix is not on the list, with the list in the reason', () => {
    const [violation] = violationsOf(SCHEMA, [{ ...GOOD, id: 'https://evil.example/Payment' }]);
    expect(violation).toMatchObject({ path: '$[0].id', rule: 'prefix-not-allowed' });
    expect(violation?.detail).toContain('https://schema.org/');
  });

  it('checks every element of a multivalued IRI slot', () => {
    const [violation] = violationsOf(SCHEMA, [
      { ...GOOD, dependsOn: ['https://example.test/Postgres', 'https://evil.example/Redis'] },
    ]);
    expect(violation).toMatchObject({ path: '$[0].dependsOn[1]', rule: 'prefix-not-allowed' });
  });

  it('admits nothing when the whitelist is empty, because an empty list is a decision', () => {
    const closed: Schema = { ...SCHEMA, prefixes: [] };
    expect(violationsOf(closed, [GOOD])[0]).toMatchObject({ rule: 'prefix-not-allowed' });
  });

  it('constrains nothing when the schema declares no whitelist at all', () => {
    const open: Schema = { name: 'Open', slots: [{ name: 'id', range: 'iri', required: true }] };
    expect(validateRecords(open, [{ id: 'urn:isbn:0451450523' }]).ok).toBe(true);
  });

  it('accepts a prefix that matches exactly, not only one followed by more path', () => {
    const exact: Schema = {
      name: 'Exact',
      prefixes: ['https://example.test/PaymentService'],
      slots: [{ name: 'id', range: 'iri', required: true }],
    };
    expect(validateRecords(exact, [{ id: 'https://example.test/PaymentService' }]).ok).toBe(true);
  });
});

describe('one bad record does not sink the batch', () => {
  it('admits what grounds and holds what does not, each with its own reason', () => {
    const reading = admitRecords(SCHEMA, [
      GOOD,
      { ...GOOD, label: 'Ledger' },
      { id: 'https://evil.example/X', label: 'X' },
    ]);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.accepted.map((entry) => entry.index)).toEqual([0, 1]);
    expect(reading.held).toHaveLength(1);
    expect(reading.held[0]).toMatchObject({
      index: 2,
      path: '$[2]',
      violations: [expect.objectContaining({ path: '$[2].id', rule: 'prefix-not-allowed' })],
    });
  });

  it('keeps the accepted values by reference, so a caller sees what it sent', () => {
    const reading = admitRecords(SCHEMA, [GOOD]);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.accepted[0]?.value).toBe(GOOD);
  });

  it('refuses the batch when the root is not a list, instead of reading zero of one record', () => {
    const reading = admitRecords(SCHEMA, GOOD);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.violations).toEqual([
      { path: '$', rule: 'not-a-record', slot: '', detail: expect.stringContaining('a list') },
    ]);
  });

  it('refuses an element that is not a record, and names its index', () => {
    expect(violationsOf(SCHEMA, [GOOD, 'nope'])[0]).toMatchObject({
      path: '$[1]',
      rule: 'not-a-record',
    });
    expect(violationsOf(SCHEMA, [GOOD, ['nope']])[0]).toMatchObject({ path: '$[1]' });
    expect(violationsOf(SCHEMA, [GOOD, null])[0]).toMatchObject({ path: '$[1]' });
  });
});

describe('the report is complete and deterministic', () => {
  it('reports every defect of a record, sorted by path, so one round-trip fixes all of them', () => {
    const violations = violationsOf(SCHEMA, [
      { id: 'PaymentService', criticality: 9, state: 'Running', surprise: true },
    ]);
    expect(violations.map((violation) => violation.path)).toEqual([
      '$[0].criticality',
      '$[0].id',
      '$[0].label',
      '$[0].state',
      '$[0].surprise',
    ]);
  });

  it('produces the same report twice, because the verdict is a function of the payload', () => {
    const bad = [{ id: 'x', criticality: 0 }];
    expect(canonicalJson(violationsOf(SCHEMA, bad))).toBe(canonicalJson(violationsOf(SCHEMA, bad)));
  });

  it('declares every rule it can report, and reports only declared rules', () => {
    const produced = new Set<string>();
    const payloads: readonly unknown[] = [
      null,
      {},
      [null],
      [{}],
      [GOOD],
      [{ ...GOOD, id: 'x' }],
      [{ ...GOOD, criticality: 0 }],
      [{ ...GOOD, state: 'x' }],
      [{ ...GOOD, criticality: '3' }],
      [{ ...GOOD, extra: 1 }],
      [{ ...GOOD, id: 'https://evil.example/x' }],
    ];
    for (const payload of payloads) {
      const verdict = validateRecords(SCHEMA, payload);
      if (verdict.ok) continue;
      for (const violation of verdict.violations) produced.add(violation.rule);
    }
    for (const rule of produced) expect(SCHEMA_RULES).toContain(rule);
    expect([...produced].sort()).toEqual(
      [
        'missing-required',
        'not-a-record',
        'not-an-iri',
        'not-in-value-set',
        'out-of-range',
        'prefix-not-allowed',
        'unknown-slot',
        'wrong-type',
      ].sort(),
    );
  });
});

describe('the ranges a numeric proposal uses', () => {
  const NUMERIC: Schema = {
    name: 'Sample',
    slots: [
      { name: 'score', range: 'number', min: 0, max: 1, required: true },
      { name: 'active', range: 'boolean' },
    ],
  };

  it('accepts a fractional number and a boolean', () => {
    expect(validateRecords(NUMERIC, [{ score: 0.42, active: true }])).toEqual({
      ok: true,
      records: [{ score: 0.42, active: true }],
    });
  });

  it('refuses a string where a boolean is declared, which is the one conversion not to make', () => {
    expect(violationsOf(NUMERIC, [{ score: 0.5, active: 'yes' }])[0]).toMatchObject({
      path: '$[0].active',
      rule: 'wrong-type',
    });
  });

  it('bounds a fractional number as readily as an integer', () => {
    expect(violationsOf(NUMERIC, [{ score: 1.5 }])[0]).toMatchObject({
      path: '$[0].score',
      rule: 'out-of-range',
    });
    expect(violationsOf(NUMERIC, [{ score: -0.1 }])[0]).toMatchObject({ rule: 'out-of-range' });
  });
});

describe('the schema validates itself before it validates anything', () => {
  it('passes on a schema whose slots are all legal', () => {
    expect(validateSchema(SCHEMA)).toEqual([]);
  });

  it('refuses a duplicate slot, because two rules for one name is no rule', () => {
    const problems = validateSchema({
      name: 'Dup',
      slots: [
        { name: 'id', range: 'string' },
        { name: 'id', range: 'integer' },
      ],
    });
    expect(problems.map((problem) => problem.problem)).toEqual(['duplicate slot id']);
  });

  it('refuses an empty slot name and an empty schema name', () => {
    expect(validateSchema({ name: ' ', slots: [{ name: 'id', range: 'string' }] })).toEqual([
      { slot: '', problem: 'empty schema name' },
    ]);
    expect(
      validateSchema({ name: 'N', slots: [{ name: ' ', range: 'string' }] }).map((p) => p.problem),
    ).toEqual(['empty slot name']);
  });

  it('refuses a value set on a slot that cannot hold one', () => {
    expect(
      validateSchema({ name: 'N', slots: [{ name: 'n', range: 'integer', valueSet: ['a'] }] }).map(
        (problem) => problem.problem,
      ),
    ).toEqual(['value set on integer slot n']);
  });

  it('refuses an empty value set, which would admit nothing while looking like a constraint', () => {
    expect(
      validateSchema({ name: 'N', slots: [{ name: 's', range: 'string', valueSet: [] }] }).map(
        (problem) => problem.problem,
      ),
    ).toEqual(['empty value set on s']);
  });

  it('refuses a range whose bounds are inverted, or open', () => {
    expect(
      validateSchema({ name: 'N', slots: [{ name: 'n', range: 'integer', min: 5, max: 1 }] }).map(
        (problem) => problem.problem,
      ),
    ).toEqual(['min > max on n']);
    expect(
      validateSchema({ name: 'N', slots: [{ name: 'n', range: 'string', min: 1 }] }).map(
        (problem) => problem.problem,
      ),
    ).toEqual(['min/max on non-numeric slot n']);
  });

  it('refuses a prefix that is not an absolute IRI, whatever its delimiter', () => {
    for (const prefix of ['example.test/', 'schema.org']) {
      expect(
        validateSchema({
          name: 'N',
          prefixes: [prefix],
          slots: [{ name: 'id', range: 'iri' }],
        }).map((problem) => problem.problem),
        prefix,
      ).toEqual([`prefix ${prefix} is not an absolute IRI`]);
    }
  });

  it('refuses a prefix that has no delimiter, because concatenation would invent a host', () => {
    expect(
      validateSchema({
        name: 'N',
        prefixes: ['https://schema.org'],
        slots: [{ name: 'id', range: 'iri' }],
      }).map((problem) => problem.problem),
    ).toEqual(['prefix https://schema.org has no delimiter']);
  });

  it('refuses a second identifier, because grounding needs one key', () => {
    expect(
      validateSchema({
        name: 'N',
        slots: [
          { name: 'a', range: 'iri', identifier: true },
          { name: 'b', range: 'iri', identifier: true },
        ],
      }).map((problem) => problem.problem),
    ).toEqual(['second identifier b']);
  });
});
