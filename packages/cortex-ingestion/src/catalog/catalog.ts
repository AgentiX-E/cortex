/**
 * The physical catalogue: what a table's columns hold, measured from decoded rows and nothing else.
 *
 * ## Why this sits here and not in `cortex-core`
 *
 * A column profile is a statement about bytes — counts, nulls, distinct values, a guessed scalar
 * kind. It is not a judgement about meaning: whether `amount` denotes the same concept as
 * `total_cny` is decided by the ontology kernel from anchored evidence, never from a profile. So
 * profiling is a pure function of the decoded rows and lives beside the decoders, while every
 * semantic verdict stays in the kernel.
 *
 * ## Why the kind is a single guess with a conservative fallback
 *
 * A column that mixes an integer and a timestamp is reported as `text`, because that is what will
 * parse it without losing a value. Guessing "numeric, ignore the dates" would make the profile
 * agree with a reader that then drops rows the profile counted.
 */

/** The scalar kinds a profile can infer from string cells. */
export type ColumnKind = 'empty' | 'numeric' | 'boolean' | 'date' | 'text';

/** One value and how many rows carried it. */
export type ValueCount = {
  readonly value: string;
  readonly count: number;
};

/** The measured shape of one column. */
export type ColumnProfile = {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly rows: number;
  readonly nulls: number;
  readonly distinct: number;
  readonly min?: string;
  readonly max?: string;
  readonly top: readonly ValueCount[];
};

/** The catalogue of one decoded table. */
export type TableCatalog = {
  readonly table: string;
  readonly sourceHash: string;
  readonly rows: number;
  readonly columns: readonly ColumnProfile[];
};

const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;
const BOOLEAN = /^(?:true|false)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;

function kindOfValue(value: string): ColumnKind {
  if (NUMBER.test(value)) return 'numeric';
  if (BOOLEAN.test(value)) return 'boolean';
  if (DATE.test(value)) return 'date';
  return 'text';
}

function inferKind(values: readonly string[]): ColumnKind {
  let kind: ColumnKind = 'empty';
  for (const value of values) {
    if (value === '' || kind === 'text') continue;
    const seen = kindOfValue(value);
    if (kind === 'empty') kind = seen;
    else if (kind !== seen) kind = 'text';
  }
  return kind;
}

function cellOf(cells: Readonly<Record<string, string>>, name: string): string {
  return cells[name] ?? '';
}

function profileColumn(
  name: string,
  rows: readonly Readonly<Record<string, string>>[],
): ColumnProfile {
  const values = rows.map((cells) => cellOf(cells, name));
  const present = values.filter((value) => value !== '');
  const kind = inferKind(values);
  const counts = new Map<string, number>();
  for (const value of present) counts.set(value, (counts.get(value) ?? 0) + 1);
  const top = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) =>
      left.count === right.count ? (left.value < right.value ? -1 : 1) : right.count - left.count,
    )
    .slice(0, 3);
  const base = {
    name,
    kind,
    rows: rows.length,
    nulls: rows.length - present.length,
    distinct: counts.size,
    top,
  };
  if (kind === 'numeric' || kind === 'date' || kind === 'boolean') {
    const ordered =
      kind === 'numeric' ? [...present].sort((a, b) => Number(a) - Number(b)) : [...present].sort();
    return { ...base, min: ordered[0] as string, max: ordered[ordered.length - 1] as string };
  }
  return base;
}

/** Profile every column of a table of string cells. */
export function profileTable(
  table: string,
  hash: string,
  rows: readonly Readonly<Record<string, string>>[],
): TableCatalog {
  const names = [...new Set(rows.flatMap((cells) => Object.keys(cells)))].sort();
  return {
    table,
    sourceHash: hash,
    rows: rows.length,
    columns: names.map((name) => profileColumn(name, rows)),
  };
}
