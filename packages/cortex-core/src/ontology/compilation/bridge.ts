/**
 * Which tables are bridges, and which only look like one.
 *
 * ## The failure this prevents
 *
 * A many-to-many relation in a relational schema is not a relation: it is a *table* with two foreign
 * keys and no payload. A compiler that treats every table as an entity answers "how many orders
 * contain product X" by joining `orders` to `order_items` to `products` — correct — and answers "how
 * many products does this order have" by counting rows of `products` — wrong, and wrong in a way that
 * returns a plausible number.
 *
 * So bridge detection is a compilation decision, made once, from the schema alone, and recorded per
 * table. The rule is deliberately narrow: **a table is a bridge when its primary key is exactly the
 * union of two foreign keys, each pointing at a different table.** Narrow because a false positive is
 * worse than a false negative here: a table wrongly called a bridge is silently excluded from entity
 * questions, while a table wrongly called an entity still answers bridge questions through the join
 * path the compiler already knows how to build.
 *
 * ## Every table gets a row, including the ones that are not bridges
 *
 * The alternative — a list of bridges — cannot distinguish "this table is an entity" from "this table
 * was not considered", and a reader of the output has no way to tell whether 4 bridges out of 12 tables
 * means 8 entities or 8 misses. So the enumeration is total, each row names the reason it reached its
 * verdict, and `bridges` is a count of the rows whose verdict is `bridge` rather than a length of a
 * filtered list.
 *
 * ## Why provenance is per row
 *
 * `O-67` asks for it, and the reason is operational: when one table in a 200-table catalogue is
 * misclassified, the question is "which rule put it there", and answering it from a single enumeration
 * level record would mean re-running the enumeration to find the row. Each row carries the rule that
 * decided it, so the row can be quoted on its own.
 */

import { type CatalogForeignKey, type CatalogSnapshot, type CatalogTable } from './catalog.js';
import type { CompiledModel } from './model.js';
import { provenanceOf, sealArtefact, type Artefact } from './provenance.js';

/** Why a table is, or is not, a bridge. */
export type BridgeReason =
  | 'composite-key-of-two-foreign-keys'
  | 'no-foreign-key'
  | 'single-foreign-key'
  | 'three-or-more-foreign-keys'
  | 'foreign-keys-overlap'
  | 'same-table-pair'
  | 'surrogate-primary-key'
  | 'composite-key-not-covered';

/** One sentence per reason, which is the definition of the enum. */
export const BRIDGE_REASON_MEANING: Readonly<Record<BridgeReason, string>> = Object.freeze({
  'composite-key-of-two-foreign-keys':
    'the primary key is exactly the union of two foreign keys to different tables, which is a relation',
  'no-foreign-key': 'a table with no foreign key relates nothing to anything else',
  'single-foreign-key': 'one foreign key is a child table, not a relation between two things',
  'three-or-more-foreign-keys':
    'three foreign keys in one key is a ternary relation, which a two-ended bridge cannot express',
  'foreign-keys-overlap':
    'the two foreign keys share a column, so one column points at two rows and neither join is sound',
  'same-table-pair':
    'both foreign keys point at one table, so the two ends are indistinguishable and a traversal has no direction',
  'surrogate-primary-key':
    'the primary key is a single non-foreign column, so the table identifies rows of its own rather than pairs',
  'composite-key-not-covered':
    'the primary key is neither the union of the two foreign keys nor a surrogate, so the pairing is over a third thing',
});

/** The reasons as a list. */
export const BRIDGE_REASONS: readonly BridgeReason[] = Object.freeze(
  Object.keys(BRIDGE_REASON_MEANING) as BridgeReason[],
);

/** One end of a bridge: the column that points and the column it points at. */
export type BridgeLink = {
  readonly table: string;
  readonly columns: readonly string[];
  readonly references: readonly string[];
};

/** One table's verdict. `left` and `right` are `''` unless the verdict is `bridge`. */
export type BridgeRow = {
  readonly table: string;
  readonly verdict: 'bridge' | 'not-a-bridge';
  readonly reason: BridgeReason;
  readonly left: string;
  readonly right: string;
  readonly links: readonly BridgeLink[];
  readonly provenance: Artefact<null>['provenance'];
};

/** The whole enumeration: every table, and how many are bridges. */
export type BridgeEnumeration = {
  readonly rows: readonly BridgeRow[];
  readonly bridges: number;
};

function linkOf(key: CatalogForeignKey): BridgeLink {
  return Object.freeze({ table: key.table, columns: key.columns, references: key.references });
}

/**
 * Decide one table, in a fixed order.
 *
 * The order is the rule: a table with two foreign keys *and* a surrogate key is reported as
 * `surrogate-primary-key` and not as `composite-key-not-covered`, so a reader who sees the former
 * knows the latter was not the reason.
 */
function classify(table: CatalogTable): {
  verdict: 'bridge' | 'not-a-bridge';
  reason: BridgeReason;
  left: string;
  right: string;
  links: readonly BridgeLink[];
} {
  const keys = table.foreignKeys;
  if (keys.length === 0) {
    return { verdict: 'not-a-bridge', reason: 'no-foreign-key', left: '', right: '', links: [] };
  }
  if (keys.length === 1) {
    return {
      verdict: 'not-a-bridge',
      reason: 'single-foreign-key',
      left: '',
      right: '',
      links: [],
    };
  }
  if (keys.length > 2) {
    return {
      verdict: 'not-a-bridge',
      reason: 'three-or-more-foreign-keys',
      left: '',
      right: '',
      links: [],
    };
  }
  // The three length checks above leave exactly two keys. Read through a cast rather than a guard,
  // because a guard here would be a branch no input can enter and no test can cover.
  const first = keys[0] as CatalogForeignKey;
  const second = keys[1] as CatalogForeignKey;
  const firstColumns = new Set(first.columns);
  if (second.columns.some((column) => firstColumns.has(column))) {
    return {
      verdict: 'not-a-bridge',
      reason: 'foreign-keys-overlap',
      left: '',
      right: '',
      links: [],
    };
  }
  if (first.table === second.table) {
    return { verdict: 'not-a-bridge', reason: 'same-table-pair', left: '', right: '', links: [] };
  }
  const key = new Set(table.primaryKey);
  if (table.primaryKey.length === 1) {
    const only = table.primaryKey[0] as string;
    if (!firstColumns.has(only) && !second.columns.includes(only)) {
      return {
        verdict: 'not-a-bridge',
        reason: 'surrogate-primary-key',
        left: '',
        right: '',
        links: [],
      };
    }
  }
  const union = new Set([...first.columns, ...second.columns]);
  if (union.size !== key.size || [...union].some((column) => !key.has(column))) {
    return {
      verdict: 'not-a-bridge',
      reason: 'composite-key-not-covered',
      left: '',
      right: '',
      links: [],
    };
  }
  return {
    verdict: 'bridge',
    reason: 'composite-key-of-two-foreign-keys',
    // The snapshot sorts foreign keys by target then columns, so which key is `left` is a property of
    // the catalogue rather than of the order this file happened to read.
    left: first.table,
    right: second.table,
    links: [linkOf(first), linkOf(second)],
  };
}

/**
 * Enumerate every table's verdict.
 *
 * `model` is taken, not used: the fingerprint has to travel in each row's provenance, because a bridge
 * row that names the catalogue but not the model cannot be told apart from one compiled against a
 * vocabulary where `order_items` meant something else.
 */
export function enumerateBridges(
  snapshot: CatalogSnapshot,
  model: CompiledModel,
): Artefact<BridgeEnumeration> {
  const rows: BridgeRow[] = [];
  // Iterating the snapshot, not a name index, so the row order is the catalogue's sorted order and the
  // enumeration is byte-identical across processes.
  for (const table of snapshot.tables) {
    const verdict = classify(table);
    rows.push(
      Object.freeze({
        table: table.name,
        verdict: verdict.verdict,
        reason: verdict.reason,
        left: verdict.left,
        right: verdict.right,
        links: Object.freeze(verdict.links),
        provenance: provenanceOf(snapshot, model.fingerprint, [`bridge.${verdict.reason}`]),
      }),
    );
  }
  const bridges = rows.filter((row) => row.verdict === 'bridge').length;
  return sealArtefact(
    Object.freeze({ rows: Object.freeze(rows), bridges }),
    provenanceOf(snapshot, model.fingerprint, ['bridge.enumeration']),
  );
}
