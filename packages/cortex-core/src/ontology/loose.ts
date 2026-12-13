/**
 * Reading a model's proposal as loosely as it was written, and recording every liberty taken.
 *
 * ## Why a trail, and not a cleaner
 *
 * A model asked for components returns `{"components": [...]}`, `criticality: "3"`, `" ACTIVE "`,
 * and `state: null` for the one it does not know. Every one of those is a fact about the *proposal*,
 * and a normaliser that fixes them silently destroys the only evidence of how the model actually
 * answers. Two consequences follow, and they are the design:
 *
 * 1. **A repair is a value with a path.** `{path, rule, from, to}` is enough for a reader to decide
 *    whether the repair was fair, and enough for a test to prove it happened.
 * 2. **`externalProposal` is `true` by type.** It says where the payload came from, not how dirty it
 *    was, so no repair path can clear it -- a clean external proposal is still external, and reading
 *    `repairs.length === 0` as "this came from inside" is the mistake this field makes impossible.
 *
 * ## What is repaired, and what is left to validation
 *
 * The seven repairs are all *shape* liberties: a wrapper object, a lone record, a null for an absent
 * optional slot, a scalar where a list belongs, a number spelled as a string, whitespace, and a case
 * mismatch against a declared set. None of them invents a fact. Everything that would require one --
 * an out-of-range number, a value outside the set, a missing required slot, an unknown slot, an
 * identifier outside the prefix whitelist -- is left exactly as it is for `schema.ts` to hold, because
 * a normaliser that clamps `criticality: 9` to `5` is writing the proposal rather than reading it.
 *
 * The one repair that is a *choice* is case folding, and it refuses to choose when two members of the
 * set differ only by case: `['Active', 'active']` with input `ACTIVE` is ambiguous, and picking the
 * first is how a normaliser becomes a source of silent disagreement.
 *
 * ## Why text extraction is not here
 *
 * Stripping a code fence or a "here is the JSON" preamble is parsing, and `cortex-memory/parse.ts`
 * already owns that reader (`stripDecoration`). A second reader of the same fences would have to be
 * kept in step with the first, and the failure would be silent: one accepts ```` ```JSON ```` and the
 * other does not. So this module takes the parsed value, and the caller's parser is the only place
 * that knows what a fence looks like.
 */

import type { Schema, Slot } from './schema.js';

/** The seven liberties this module takes. */
export type LooseRule =
  | 'unwrap-single-key'
  | 'wrap-single-record'
  | 'null-to-absent'
  | 'scalar-to-list'
  | 'numeric-string'
  | 'trim'
  | 'case-fold-enum';

/** One sentence per rule, which is the definition of the enum. */
export const REPAIR_MEANING: Readonly<Record<LooseRule, string>> = Object.freeze({
  'unwrap-single-key': 'a one-key object wrapped the list the schema asked for',
  'wrap-single-record': 'a lone record was returned where the schema asked for a list',
  'null-to-absent': 'a null stood for an optional slot the proposal does not carry',
  'scalar-to-list': 'a single value stood in for a one-element list',
  'numeric-string': 'a number was spelled as a string',
  trim: 'the value carried surrounding whitespace',
  'case-fold-enum': 'the value differed from a declared member only by case',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const LOOSE_RULES: readonly LooseRule[] = Object.freeze(
  Object.keys(REPAIR_MEANING) as LooseRule[],
);

/** One liberty taken. `to` is `undefined` when the repair removed the value. */
export type Repair = {
  readonly path: string;
  readonly rule: LooseRule;
  readonly from: unknown;
  readonly to: unknown;
};

/** A readable proposal, its trail, and its provenance. */
export type LooseReading =
  | {
      readonly ok: true;
      readonly records: readonly unknown[];
      readonly repairs: readonly Repair[];
      readonly externalProposal: true;
    }
  | {
      readonly ok: false;
      readonly reason: 'not-proposable';
      readonly detail: string;
      readonly repairs: readonly Repair[];
      readonly externalProposal: true;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A number spelled as a string: digits, an optional fraction, an optional sign. */
const NUMERIC_TEXT = /^-?\d+(?:\.\d+)?$/;

/** The root, made into a list if it can be, and the repair that did it. */
function rootRecords(raw: unknown, repairs: Repair[]): readonly unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  const only = keys[0];
  if (keys.length === 1 && only !== undefined && Array.isArray(raw[only])) {
    repairs.push({ path: `$.${only}`, rule: 'unwrap-single-key', from: raw, to: raw[only] });
    return raw[only] as readonly unknown[];
  }
  repairs.push({ path: '$', rule: 'wrap-single-record', from: raw, to: [raw] });
  return [raw];
}

/**
 * The scalar repairs, in the order they must run: trim first, because `" ACTIVE "` is not a case
 * mismatch until the whitespace is gone, and last the numeric reading, because `" 3 "` is not a
 * number until it is trimmed.
 */
function repairScalar(slot: Slot, value: unknown, path: string, repairs: Repair[]): unknown {
  let current = value;
  if (typeof current === 'string') {
    const trimmed = current.trim();
    if (trimmed !== current) {
      repairs.push({ path, rule: 'trim', from: current, to: trimmed });
      current = trimmed;
    }
    if (slot.valueSet !== undefined && !slot.valueSet.includes(current as string)) {
      const matches = slot.valueSet.filter(
        (member) => member.toLowerCase() === (current as string).toLowerCase(),
      );
      // Exactly one: two members that differ only by case make the intended one unknowable, and a
      // normaliser that picks the first has decided something the model did not say.
      if (matches.length === 1) {
        repairs.push({ path, rule: 'case-fold-enum', from: current, to: matches[0] });
        current = matches[0];
      }
    }
    if (
      (slot.range === 'integer' || slot.range === 'number') &&
      NUMERIC_TEXT.test(current as string)
    ) {
      const numeric = Number(current);
      if (Number.isFinite(numeric) && (slot.range !== 'integer' || Number.isInteger(numeric))) {
        repairs.push({ path, rule: 'numeric-string', from: current, to: numeric });
        current = numeric;
      }
    }
  }
  return current;
}

/** One record, with the slots the schema declares repaired and everything else untouched. */
function normaliseRecord(
  schema: Schema,
  record: Record<string, unknown>,
  path: string,
  repairs: Repair[],
): Record<string, unknown> {
  let copy: Record<string, unknown> | null = null;
  const edit = (): Record<string, unknown> => {
    copy ??= { ...record };
    return copy;
  };
  for (const slot of schema.slots) {
    const value = record[slot.name];
    if (value === undefined) continue;
    const slotPath = `${path}.${slot.name}`;
    if (value === null) {
      // Only for an optional slot: a `null` in a required slot is an absent fact that the proposal
      // has to supply, and deleting the key would let validation call it "missing" instead.
      if (slot.required !== true) {
        repairs.push({ path: slotPath, rule: 'null-to-absent', from: null, to: undefined });
        delete edit()[slot.name];
      }
      continue;
    }
    if (slot.multivalued === true) {
      const wrapped = !Array.isArray(value);
      if (wrapped) {
        repairs.push({ path: slotPath, rule: 'scalar-to-list', from: value, to: [value] });
      }
      const list = (wrapped ? [value] : value) as readonly unknown[];
      const repaired = list.map((element, index) =>
        repairScalar(slot, element, `${slotPath}[${index}]`, repairs),
      );
      // The wrap itself is a change: assigning only when an *element* moved would record a repair the
      // record does not carry, which is a trail that lies in the one direction that matters.
      if (wrapped || repaired.some((element, index) => element !== list[index])) {
        edit()[slot.name] = repaired;
      }
      continue;
    }
    const repaired = repairScalar(slot, value, slotPath, repairs);
    if (repaired !== value) edit()[slot.name] = repaired;
  }
  return copy ?? record;
}

/**
 * Read a proposal as loosely as it was written.
 *
 * A record with no repair is handed back, not copied: the trail says what changed, so an untouched
 * record is evidence that nothing did.
 */
export function normaliseLoose(raw: unknown, schema: Schema): LooseReading {
  const repairs: Repair[] = [];
  const root = rootRecords(raw, repairs);
  if (root === null) {
    return {
      ok: false,
      reason: 'not-proposable',
      detail: `$: expected a record or a list of records, found ${raw === null ? 'null' : typeof raw}`,
      repairs: Object.freeze(repairs),
      externalProposal: true,
    };
  }
  const records = root.map((record, index) =>
    isRecord(record) ? normaliseRecord(schema, record, `$[${index}]`, repairs) : record,
  );
  return {
    ok: true,
    records: Object.freeze(records),
    repairs: Object.freeze(repairs),
    // Literal `true` in the type: no code path can hand back a proposal that claims to be internal.
    externalProposal: true,
  };
}
