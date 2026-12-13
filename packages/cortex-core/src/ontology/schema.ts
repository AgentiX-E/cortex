/**
 * The schema a model's proposal is validated against, and the two readings it supports.
 *
 * ## Why the layer validates a proposal at all
 *
 * A model asked for twelve components returns eleven well-formed ones, one with `criticality: "3"`,
 * and one whose identifier names a namespace nobody declared. The three failures need three different
 * responses, and none of them is "reject the batch":
 *
 * - a **type** that is close but wrong is worth repairing, and the repair must be recorded (`loose.ts`);
 * - an **identifier** outside the whitelist is a fabricated entity, and `SPIRES`-style grounding
 *   scores it as zero -- it must be *held*, not dropped, so that the proposal it came from can be
 *   re-asked with the reason attached;
 * - a **missing required slot** is a fact the proposal does not contain, and no amount of repair
 *   invents it.
 *
 * So this module produces violations rather than a boolean, names the field path of every one, and
 * `admitRecords` splits a batch into what stands and what is held. The alternative -- one verdict for
 * the batch -- makes a single hallucinated identifier cost eleven good components, which is the
 * failure mode that teaches a caller to stop validating.
 *
 * ## Why this is not JSON Schema
 *
 * Two differences carry the weight. **A prefix whitelist is part of the schema**, because an
 * identifier is only meaningful relative to the namespaces the layer actually holds; JSON Schema has
 * `pattern`, which would put the same list in every slot that happens to be an IRI and let the copies
 * drift. **An empty list means nothing**, because `[]` for a required multivalued slot is an absent
 * fact, not an empty one -- a distinction `JSON Schema` makes with `minItems`, which is a third thing
 * to remember and forget.
 *
 * ## Why the reason set is its own closed enum
 *
 * `contract.ts` classifies refusals of the kernel's five *actions*, where the payload was built by the
 * caller and the reader is an operator asking "why was this not written". This one classifies defects
 * of a *proposal*, where the payload was written by a model and the reader is the pipeline deciding
 * what to repair, what to hold and what to ask again. The two sets share their shape -- a derived
 * list, one sentence per member, no member unreachable -- and nothing else, because a merged enum
 * would make `not-in-value-set` a legal answer to "why was this memory not written".
 */

import { codePointCompare } from './terms.js';

/** The kinds of value a slot can hold. */
export type SlotRange = 'string' | 'integer' | 'number' | 'boolean' | 'iri';

/** One field of a proposed record. */
export type Slot = {
  readonly name: string;
  readonly range: SlotRange;
  /** Absent or empty is a violation. Default false. */
  readonly required?: boolean;
  /** The slot holds a list; an element is checked at `path[i]`. Default false. */
  readonly multivalued?: boolean;
  /** The closed set of strings the slot admits. Only meaningful for `string`. */
  readonly valueSet?: readonly string[];
  /** Numeric bounds, inclusive. Only meaningful for `integer` and `number`. */
  readonly min?: number;
  readonly max?: number;
  /** At most one slot per schema; `grounding.ts` resolves identifiers by it. */
  readonly identifier?: boolean;
};

/** The schema. `prefixes` absent means unconstrained; `[]` means nothing is allowed. */
export type Schema = {
  readonly name: string;
  readonly slots: readonly Slot[];
  readonly prefixes?: readonly string[];
};

/** Why one value of one record is not admissible. */
export type SchemaRule =
  | 'not-a-record'
  | 'unknown-slot'
  | 'missing-required'
  | 'wrong-type'
  | 'not-an-iri'
  | 'prefix-not-allowed'
  | 'not-in-value-set'
  | 'out-of-range';

/** One sentence per rule, which is the definition of the enum. */
export const RULE_MEANING: Readonly<Record<SchemaRule, string>> = Object.freeze({
  'not-a-record': 'the value is not a record, so it has no slots to validate',
  'unknown-slot': 'the record carries a field the schema does not define, which nobody will read',
  'missing-required': 'a required slot is absent or empty, and no repair invents a fact',
  'wrong-type': 'the value is not of the range the slot declares',
  'not-an-iri': 'the value is not an absolute IRI, so it cannot identify anything',
  'prefix-not-allowed': 'the identifier names a namespace the layer does not hold',
  'not-in-value-set': 'the value is outside the closed set the slot declares',
  'out-of-range': 'the number is outside the bounds the slot declares',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const SCHEMA_RULES: readonly SchemaRule[] = Object.freeze(
  Object.keys(RULE_MEANING) as SchemaRule[],
);

/** One violation. `slot` is the schema's name for the field, or the record's key when unknown. */
export type SchemaViolation = {
  readonly path: string;
  readonly rule: SchemaRule;
  readonly slot: string;
  readonly detail: string;
};

/** A problem with the schema itself, found by `validateSchema`. */
export type SchemaProblem = {
  readonly slot: string;
  readonly problem: string;
};

/** The batch verdict: every violation, or the records as read. */
export type SchemaVerdict =
  | { readonly ok: true; readonly records: readonly unknown[] }
  | { readonly ok: false; readonly violations: readonly SchemaViolation[] };

/** A record that stands. The value is the caller's own object, not a copy. */
export type AcceptedRecord = {
  readonly index: number;
  readonly path: string;
  readonly value: unknown;
};

/** A record that does not, with every reason it does not. */
export type HeldRecord = {
  readonly index: number;
  readonly path: string;
  readonly violations: readonly SchemaViolation[];
};

/** The split reading. */
export type SchemaReading =
  | { readonly ok: false; readonly violations: readonly SchemaViolation[] }
  | {
      readonly ok: true;
      readonly accepted: readonly AcceptedRecord[];
      readonly held: readonly HeldRecord[];
    };

/** An absolute IRI: a scheme, then anything without whitespace. */
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/;

/** A namespace prefix ends at a delimiter; anything else concatenates into a different host. */
const PREFIX_DELIMITED = /[/#:]$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The five type tests, as a total map.
 *
 * A `switch` with a `default: throw` would add an unreachable branch that no test can enter; a
 * `Record<SlotRange, ...>` makes a sixth range a compile error with no dead code to carry.
 */
const TYPE_TESTS: Readonly<Record<SlotRange, (value: unknown) => boolean>> = Object.freeze({
  string: (value) => typeof value === 'string',
  iri: (value) => typeof value === 'string',
  integer: (value) => typeof value === 'number' && Number.isInteger(value),
  // Finite, not merely numeric: `Infinity` is a number and cannot be a count.
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  boolean: (value) => typeof value === 'boolean',
});

/** The checks one scalar must pass, in the order of the repair: type, identity, set, bounds. */
function checkScalar(
  schema: Schema,
  slot: Slot,
  value: unknown,
  path: string,
): readonly SchemaViolation[] {
  const violation = (rule: SchemaRule, detail: string): SchemaViolation => ({
    path,
    rule,
    slot: slot.name,
    detail: `${path}: ${detail}. ${RULE_MEANING[rule]}`,
  });
  if (!TYPE_TESTS[slot.range](value)) {
    return [
      violation(
        'wrong-type',
        `expected ${slot.range}, found ${Array.isArray(value) ? 'array' : typeof value}`,
      ),
    ];
  }
  if (slot.range === 'iri') {
    const iri = value as string;
    if (!ABSOLUTE_IRI.test(iri)) return [violation('not-an-iri', `${iri} has no scheme`)];
    // A whitelist that is present is enforced; one that is absent constrains nothing, and an empty
    // one admits nothing. Those are three states, and collapsing the last two would make a policy of
    // "no namespace" indistinguishable from no policy.
    if (
      schema.prefixes !== undefined &&
      !schema.prefixes.some((prefix) => iri.startsWith(prefix))
    ) {
      return [
        violation(
          'prefix-not-allowed',
          `${iri} matches none of ${schema.prefixes.length === 0 ? 'an empty whitelist' : schema.prefixes.join(', ')}`,
        ),
      ];
    }
  }
  if (slot.valueSet !== undefined && !slot.valueSet.includes(value as string)) {
    return [
      violation('not-in-value-set', `${String(value)} is not one of ${slot.valueSet.join(', ')}`),
    ];
  }
  if (typeof value === 'number') {
    if (slot.min !== undefined && value < slot.min) {
      return [violation('out-of-range', `${value} is below ${slot.min}`)];
    }
    if (slot.max !== undefined && value > slot.max) {
      return [violation('out-of-range', `${value} is above ${slot.max}`)];
    }
  }
  return [];
}

/** The checks one record must pass: which slots are missing, which fields are unknown, and each value. */
function checkRecord(
  schema: Schema,
  record: Readonly<Record<string, unknown>>,
  path: string,
): readonly SchemaViolation[] {
  const violations: SchemaViolation[] = [];
  const declared = new Set(schema.slots.map((slot) => slot.name));
  for (const key of Object.keys(record)) {
    if (declared.has(key)) continue;
    violations.push({
      path: `${path}.${key}`,
      rule: 'unknown-slot',
      slot: key,
      detail: `${path}.${key}: ${RULE_MEANING['unknown-slot']}`,
    });
  }
  for (const slot of schema.slots) {
    const value = record[slot.name];
    // `null` is absent, not wrong-typed: `{"id": null}` and a record that omits `id` reach the same
    // place from different producers, and `contract.ts` refuses the two with the same reason for the
    // same purpose. An empty list for a multivalued slot is the third spelling of absence.
    const absent =
      value === undefined ||
      value === null ||
      (slot.multivalued === true && Array.isArray(value) && value.length === 0);
    if (absent) {
      if (slot.required === true) {
        violations.push({
          path: `${path}.${slot.name}`,
          rule: 'missing-required',
          slot: slot.name,
          detail: `${path}.${slot.name}: ${RULE_MEANING['missing-required']}`,
        });
      }
      continue;
    }
    if (slot.multivalued === true) {
      if (!Array.isArray(value)) {
        violations.push({
          path: `${path}.${slot.name}`,
          rule: 'wrong-type',
          slot: slot.name,
          detail: `${path}.${slot.name}: expected a list, found ${typeof value}. ${RULE_MEANING['wrong-type']}`,
        });
        continue;
      }
      for (const [index, element] of value.entries()) {
        violations.push(...checkScalar(schema, slot, element, `${path}.${slot.name}[${index}]`));
      }
      continue;
    }
    violations.push(...checkScalar(schema, slot, value, `${path}.${slot.name}`));
  }
  return violations;
}

/**
 * Order violations by path so the report is a function of the payload.
 *
 * No secondary key: a valid schema declares each slot once, so two violations cannot share a path,
 * and `Array.prototype.sort` is stable, so even a malformed schema's report is deterministic.
 */
function ordered(violations: readonly SchemaViolation[]): readonly SchemaViolation[] {
  return Object.freeze([...violations].sort((a, b) => codePointCompare(a.path, b.path)));
}

/** The refusal of a payload whose root is not a list, shared by both readings. */
function ROOT_REFUSAL(records: unknown): SchemaViolation {
  return {
    path: '$',
    rule: 'not-a-record',
    slot: '',
    detail: `$: expected a list of records, found ${records === null ? 'null' : typeof records}. ${RULE_MEANING['not-a-record']}`,
  };
}

/** Every violation of one record at `path`, including the record's own shape. */
function violationsAt(schema: Schema, record: unknown, path: string): readonly SchemaViolation[] {
  if (!isRecord(record)) {
    return [
      {
        path,
        rule: 'not-a-record',
        slot: '',
        detail: `${path}: expected a record, found ${record === null ? 'null' : Array.isArray(record) ? 'array' : typeof record}. ${RULE_MEANING['not-a-record']}`,
      },
    ];
  }
  return checkRecord(schema, record, path);
}

/**
 * Validate a batch of proposed records.
 *
 * Takes `unknown` because the batch arrives as parsed JSON: a caller whose type already said "array of
 * records" would have pre-approved the `{"components": {...}}` wrapper this is here to refuse.
 */
export function validateRecords(schema: Schema, records: unknown): SchemaVerdict {
  if (!Array.isArray(records)) return { ok: false, violations: [ROOT_REFUSAL(records)] };
  const violations: SchemaViolation[] = [];
  for (const [index, record] of records.entries()) {
    violations.push(...violationsAt(schema, record, `$[${index}]`));
  }
  if (violations.length > 0) return { ok: false, violations: ordered(violations) };
  return { ok: true, records };
}

/**
 * Read a batch as what stands and what is held.
 *
 * The whole-batch verdict exists for a caller that wants one answer; this one exists because a caller
 * that wants one answer from a batch of twenty has to choose between dropping nineteen and accepting a
 * fabricated entity, and both are worse than holding one.
 */
export function admitRecords(schema: Schema, records: unknown): SchemaReading {
  // A split of something that is not a list would be a split of nothing, and would read as "the batch
  // was empty" rather than "the batch was not a list".
  if (!Array.isArray(records)) return { ok: false, violations: [ROOT_REFUSAL(records)] };
  const accepted: AcceptedRecord[] = [];
  const held: HeldRecord[] = [];
  for (const [index, record] of records.entries()) {
    const path = `$[${index}]`;
    // Checked at the record's own path. Re-entering `validateRecords` with `[record]` would report
    // every held record as `$[0]`, which is a report about which record failed that cannot be read.
    const violations = ordered(violationsAt(schema, record, path));
    if (violations.length === 0) {
      accepted.push({ index, path, value: record });
      continue;
    }
    held.push({ index, path, violations });
  }
  return { ok: true, accepted: Object.freeze(accepted), held: Object.freeze(held) };
}

/**
 * Check the schema before it is used.
 *
 * Every rule here is a schema that type-checks and cannot mean what it says: two rules for one name,
 * a closed set on a number, a value set that admits nothing, bounds that exclude everything, a prefix
 * that would concatenate into a different host, a second identifier.
 */
export function validateSchema(schema: Schema): readonly SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  if (schema.name.trim() === '') problems.push({ slot: '', problem: 'empty schema name' });
  const seen = new Set<string>();
  let identifier = '';
  for (const slot of schema.slots) {
    const name = slot.name.trim();
    if (name === '') problems.push({ slot: '', problem: 'empty slot name' });
    if (seen.has(name)) problems.push({ slot: name, problem: `duplicate slot ${name}` });
    seen.add(name);
    if (slot.valueSet !== undefined) {
      if (slot.range !== 'string') {
        problems.push({ slot: name, problem: `value set on ${slot.range} slot ${name}` });
      } else if (slot.valueSet.length === 0) {
        problems.push({ slot: name, problem: `empty value set on ${name}` });
      }
    }
    const numeric = slot.range === 'integer' || slot.range === 'number';
    if ((slot.min !== undefined || slot.max !== undefined) && !numeric) {
      problems.push({ slot: name, problem: `min/max on non-numeric slot ${name}` });
    }
    if (slot.min !== undefined && slot.max !== undefined && slot.min > slot.max) {
      problems.push({ slot: name, problem: `min > max on ${name}` });
    }
    if (slot.identifier === true) {
      if (identifier !== '') problems.push({ slot: name, problem: `second identifier ${name}` });
      identifier = name;
    }
  }
  for (const prefix of schema.prefixes ?? []) {
    if (!ABSOLUTE_IRI.test(prefix)) {
      problems.push({ slot: '', problem: `prefix ${prefix} is not an absolute IRI` });
    } else if (!PREFIX_DELIMITED.test(prefix)) {
      problems.push({ slot: '', problem: `prefix ${prefix} has no delimiter` });
    }
  }
  return problems;
}
