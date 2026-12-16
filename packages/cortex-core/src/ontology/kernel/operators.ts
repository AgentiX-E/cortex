/**
 * The nine typed reasoning operators the compiled kernel may run.
 *
 * ## Why an operator table is data
 *
 * A kernel that composes reasoning at execution time is only checkable at execution time: a typo in
 * an operator name or an argument kind becomes a wrong answer instead of a failed build. So the
 * operator set is a closed table, each entry naming its input kind, its result kind and the typed
 * arguments it accepts. `checkDsl` reads this table and refuses anything outside it, which is what
 * lets composition pay the correctness cost once, before a function is registered.
 *
 * ## Why rows
 *
 * Every operator maps a table of entity rows to a table of entity rows, with one exception: an
 * aggregate without a group returns a single row. A row is a plain record whose `id` names a
 * snapshot entity when it stands for one. Nothing here reads a clock, a random source or a store;
 * lookups go through the immutable `GraphIndex` the snapshot built.
 */

import { codePointCompare } from '../terms.js';
import type { EntityLink, GraphIndex, SnapshotRecord } from './snapshot.js';

/** A row handed between operators. */
export type Row = Readonly<Record<string, unknown>>;

/** The value kinds the type signature is written over. */
export type Kind = 'rows' | 'row' | 'text' | 'number' | 'boolean' | 'list' | 'any';

/** The kinds as a list, for validation and error messages. */
export const OP_KINDS: readonly Kind[] = Object.freeze([
  'rows',
  'row',
  'text',
  'number',
  'boolean',
  'list',
  'any',
]);

/** The nine operator names, in table order. */
export type OperatorName =
  | 'extract_runtime_slots'
  | 'lookup_entities'
  | 'traverse_relations'
  | 'project_properties'
  | 'filter_property_categorical'
  | 'filter_relation_connected'
  | 'filter_numeric'
  | 'filter_set_overlap'
  | 'aggregate_values';

/** The argument kinds an operator parameter may declare. */
export type ParamType = 'text' | 'number' | 'text-list' | 'enum';

/** One declared parameter. */
export type OperatorParam = {
  readonly name: string;
  readonly type: ParamType;
  /** Present when `type` is `'enum'`; the closed set of admitted strings. */
  readonly values?: readonly string[];
  readonly optional?: boolean;
};

/** The result of running one operator: rows, and the repairs it had to make. */
export type OperatorOutcome = {
  readonly rows: readonly Row[];
  readonly repairs: readonly string[];
};

/** One operator: its signature and its implementation. */
export type OperatorSpec = {
  readonly name: OperatorName;
  readonly input: Kind;
  readonly returns: Kind;
  readonly params: readonly OperatorParam[];
  readonly run: (
    input: readonly Row[],
    args: Readonly<Record<string, unknown>>,
    index: GraphIndex,
  ) => OperatorOutcome;
};

/** The repair reasons an operator may record. Closed, so a span tag comes from a finite set. */
export type RepairReason = 'missing-slot' | 'unknown-entity';

/** One sentence per repair reason. */
export const OP_REPAIR_MEANING: Readonly<Record<RepairReason, string>> = Object.freeze({
  'missing-slot': 'a named slot was absent from a row; the row carries null for it',
  'unknown-entity': 'a row named an entity the snapshot does not hold; the row was dropped',
});

/** The repair reasons as a list. */
export const OP_REPAIR_REASONS: readonly RepairReason[] = Object.freeze(
  Object.keys(OP_REPAIR_MEANING) as RepairReason[],
);

/** The nine operator names as a list, derived from the table below. */
export const OPERATOR_NAMES: readonly OperatorName[] = Object.freeze([
  'extract_runtime_slots',
  'lookup_entities',
  'traverse_relations',
  'project_properties',
  'filter_property_categorical',
  'filter_relation_connected',
  'filter_numeric',
  'filter_set_overlap',
  'aggregate_values',
]);

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** One row per snapshot entity, with the entity's fields flattened beside its identity. */
function entityRow(record: SnapshotRecord): Row {
  return Object.freeze({ ...record.fields, id: record.id, type: record.type, pk: record.pk });
}

function repairsOf(repairs: string[]): readonly string[] {
  return Object.freeze([...repairs]);
}

function unique(repairs: string[]): readonly string[] {
  return Object.freeze([...new Set(repairs)].sort());
}

const OPERATORS: Readonly<Record<OperatorName, OperatorSpec>> = Object.freeze({
  extract_runtime_slots: {
    name: 'extract_runtime_slots',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'names', type: 'text-list' },
      { name: 'required', type: 'text-list', optional: true },
    ],
    run(input, args) {
      const names = args.names as readonly string[];
      const required = (args.required as readonly string[] | undefined) ?? [];
      const repairs: string[] = [];
      const rows = input.map((row) => {
        const out: Record<string, unknown> = {};
        for (const name of names) {
          const present = Object.prototype.hasOwnProperty.call(row, name);
          if (!present) {
            // A missing slot is repaired to null and reported when the slot was declared required;
            // an optional slot simply carries null without claiming a defect.
            if (required.includes(name)) repairs.push('missing-slot');
            out[name] = null;
          } else {
            out[name] = row[name];
          }
        }
        return Object.freeze(out);
      });
      return { rows: Object.freeze(rows), repairs: repairsOf(repairs) };
    },
  },

  lookup_entities: {
    name: 'lookup_entities',
    input: 'rows',
    returns: 'rows',
    params: [{ name: 'field', type: 'text' }],
    run(input, args, index) {
      const field = args.field as string;
      const repairs: string[] = [];
      const rows: Row[] = [];
      for (const row of input) {
        const id = row[field];
        const record = typeof id === 'string' ? index.byId.get(id) : undefined;
        if (record === undefined) {
          repairs.push('unknown-entity');
          continue;
        }
        rows.push(entityRow(record));
      }
      return { rows: Object.freeze(rows), repairs: unique(repairs) };
    },
  },

  traverse_relations: {
    name: 'traverse_relations',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'relation', type: 'text' },
      { name: 'depth', type: 'number' },
    ],
    run(input, args, index) {
      const relation = args.relation as string;
      const depth = Math.max(0, Math.trunc(args.depth as number));
      const repairs: string[] = [];
      const seen = new Set<string>();
      const rows: Row[] = [];
      for (const row of input) {
        const id = typeof row.id === 'string' ? row.id : '';
        if (!index.byId.has(id)) {
          repairs.push('unknown-entity');
          continue;
        }
        if (seen.has(id)) continue;
        seen.add(id);
        let frontier: readonly EntityLink[] = (index.out.get(id) as readonly EntityLink[]).filter(
          (link) => link.relation === relation,
        );
        for (let step = 0; step < depth; step += 1) {
          const next: EntityLink[] = [];
          for (const link of frontier) {
            if (seen.has(link.target)) continue;
            seen.add(link.target);
            const record = index.byId.get(link.target) as SnapshotRecord;
            rows.push(entityRow(record));
            for (const out of index.out.get(link.target) as readonly EntityLink[]) {
              if (out.relation === relation) next.push(out);
            }
          }
          frontier = next;
        }
      }
      return { rows: Object.freeze(rows), repairs: unique(repairs) };
    },
  },

  project_properties: {
    name: 'project_properties',
    input: 'rows',
    returns: 'rows',
    params: [{ name: 'fields', type: 'text-list' }],
    run(input, args) {
      const fields = args.fields as readonly string[];
      const rows = input.map((row) => {
        const out: Record<string, unknown> = {};
        for (const field of fields) {
          if (Object.prototype.hasOwnProperty.call(row, field)) out[field] = row[field];
        }
        return Object.freeze(out);
      });
      return { rows: Object.freeze(rows), repairs: Object.freeze([]) };
    },
  },

  filter_property_categorical: {
    name: 'filter_property_categorical',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'field', type: 'text' },
      { name: 'values', type: 'text-list' },
    ],
    run(input, args) {
      const field = args.field as string;
      const values = args.values as readonly string[];
      const rows = input.filter(
        (row) => typeof row[field] === 'string' && values.includes(row[field] as string),
      );
      return { rows: Object.freeze([...rows]), repairs: Object.freeze([]) };
    },
  },

  filter_relation_connected: {
    name: 'filter_relation_connected',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'relation', type: 'text' },
      { name: 'anchor', type: 'text' },
    ],
    run(input, args, index) {
      const relation = args.relation as string;
      const anchor = args.anchor as string;
      const connected = new Set<string>();
      for (const out of index.out.get(anchor) ?? []) {
        if (out.relation === relation) connected.add(out.target);
      }
      for (const inbound of index.inbound.get(anchor) ?? []) {
        if (inbound.relation === relation) connected.add(inbound.from);
      }
      const rows = input.filter((row) => typeof row.id === 'string' && connected.has(row.id));
      return { rows: Object.freeze([...rows]), repairs: Object.freeze([]) };
    },
  },

  filter_numeric: {
    name: 'filter_numeric',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'field', type: 'text' },
      { name: 'op', type: 'enum', values: ['gt', 'gte', 'lt', 'lte', 'eq'] },
      { name: 'value', type: 'number' },
    ],
    run(input, args) {
      const field = args.field as string;
      const op = args.op as string;
      const threshold = args.value as number;
      const test = (candidate: number): boolean => {
        if (op === 'gt') return candidate > threshold;
        if (op === 'gte') return candidate >= threshold;
        if (op === 'lt') return candidate < threshold;
        if (op === 'lte') return candidate <= threshold;
        return candidate === threshold;
      };
      const rows: Row[] = [];
      for (const row of input) {
        const candidate = numeric(row[field]);
        if (candidate !== null && test(candidate)) rows.push(row);
      }
      return { rows: Object.freeze(rows), repairs: Object.freeze([]) };
    },
  },

  filter_set_overlap: {
    name: 'filter_set_overlap',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'field', type: 'text' },
      { name: 'values', type: 'text-list' },
    ],
    run(input, args) {
      const field = args.field as string;
      const values = args.values as readonly string[];
      const rows = input.filter((row) => {
        const cell = row[field];
        return (
          Array.isArray(cell) &&
          cell.some((entry) => typeof entry === 'string' && values.includes(entry))
        );
      });
      return { rows: Object.freeze([...rows]), repairs: Object.freeze([]) };
    },
  },

  aggregate_values: {
    name: 'aggregate_values',
    input: 'rows',
    returns: 'rows',
    params: [
      { name: 'field', type: 'text' },
      { name: 'op', type: 'enum', values: ['sum', 'count', 'mean', 'min', 'max'] },
      { name: 'groupBy', type: 'text', optional: true },
    ],
    run(input, args) {
      const field = args.field as string;
      const op = args.op as string;
      const groupBy = typeof args.groupBy === 'string' ? args.groupBy : '';
      const reduce = (rows: readonly Row[]): number | null => {
        if (op === 'count') return rows.length;
        const values: number[] = [];
        for (const row of rows) {
          const value = numeric(row[field]);
          if (value !== null) values.push(value);
        }
        if (values.length === 0) return op === 'sum' ? 0 : null;
        if (op === 'sum') return values.reduce((sum, value) => sum + value, 0);
        if (op === 'mean') return values.reduce((sum, value) => sum + value, 0) / values.length;
        if (op === 'min') return Math.min(...values);
        return Math.max(...values);
      };
      const metric = `${op}_${field}`;
      if (groupBy === '') {
        const value = reduce(input);
        return {
          rows: Object.freeze([Object.freeze({ [metric]: value })]),
          repairs: Object.freeze([]),
        };
      }
      const groups = new Map<string, Row[]>();
      for (const row of input) {
        const key = typeof row[groupBy] === 'string' ? (row[groupBy] as string) : '';
        const bucket = groups.get(key);
        if (bucket === undefined) groups.set(key, [row]);
        else bucket.push(row);
      }
      const keys = [...groups.keys()].sort(codePointCompare);
      const rows = keys.map((key) =>
        Object.freeze({ [groupBy]: key, [metric]: reduce(groups.get(key) as Row[]) }),
      );
      return { rows: Object.freeze(rows), repairs: Object.freeze([]) };
    },
  },
});

/** The operator table, frozen, in name order. */
export const OPERATOR_TABLE: Readonly<Record<OperatorName, OperatorSpec>> = OPERATORS;

/** Whether a value has the runtime shape a kind name promises. */
export function matchesKind(value: unknown, kind: Kind): boolean {
  switch (kind) {
    case 'rows':
    case 'list':
      return Array.isArray(value);
    case 'row':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'text':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'any':
      return true;
  }
}
