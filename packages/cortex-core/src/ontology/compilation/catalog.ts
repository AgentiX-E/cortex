/**
 * The catalogue: a frozen description of the tables a question may be compiled against.
 *
 * The *input* shape is `CatalogSnapshot` minus its digest, with two leniencies: `nullable` and
 * `foreignKeys` may be omitted. It is described here rather than typed, because `declareCatalog` takes
 * `unknown` and checks every field anyway — an exported input type would be a third spelling of the
 * same contract that a caller could satisfy while the value still failed the checks.
 *
 * ## Why a snapshot and not a connection
 *
 * Every "text-to-SQL" failure that is not a reasoning failure is a *schema* failure: the model wrote a
 * correct query against a table that no longer exists, or against a column renamed last Tuesday. A
 * compiler that reads the live database cannot be tested against yesterday's failure, cannot be
 * replayed, and cannot be handed to a second process without giving that process credentials.
 *
 * So the input to compilation is a value: `declareCatalog` reads a description, checks it, and returns
 * a `CatalogSnapshot` carrying a digest of its own content. Two consequences are the point of the
 * whole module. A compiled artefact can name the exact catalogue it was built from, and
 * `verifyCatalog` can prove that the snapshot in hand is the one that digest was taken from. A
 * deployment can therefore ship a compiled model with no database attached, and refuse to run it
 * against a catalogue whose content moved.
 *
 * ## Why the digest excludes the id
 *
 * `id` is a name; `digest` is content. Re-labelling the same catalogue (`prod` → `prod-2`) does not
 * change what a query means, so it must not invalidate every artefact compiled against it. The name is
 * still checked separately at emission (`provenance.ts`), because an artefact labelled `prod` must not
 * be emitted into a process that calls the same content `staging`.
 *
 * ## Input is lenient, output is canonical
 *
 * A description written by hand, or produced by an introspection script, may order its tables however
 * it likes and may omit `nullable` or `foreignKeys`. The snapshot normalises all three: tables are
 * sorted by name, foreign keys are sorted by target then columns, and an absent optional is written as
 * its default. That is what makes the digest a function of meaning rather than of spelling, and it is
 * why the types below split input (`CatalogInput`, optional fields) from output (`CatalogSnapshot`,
 * total fields).
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';

/** The physical types a column may hold. A closed set: a new kind is a compile error, not a surprise. */
export type ColumnKind = 'boolean' | 'integer' | 'real' | 'text' | 'timestamp' | 'uuid';

/** The kinds as a list, for a reader that has to report an unknown one. */
export const COLUMN_KINDS: readonly ColumnKind[] = Object.freeze([
  'boolean',
  'integer',
  'real',
  'text',
  'timestamp',
  'uuid',
]);

/** The SQL dialects whose placeholder syntax the compiler has to know. */
export type CatalogDialect = 'mysql' | 'postgres' | 'sqlite';

/** The dialects as a list. */
export const CATALOG_DIALECTS: readonly CatalogDialect[] = Object.freeze([
  'mysql',
  'postgres',
  'sqlite',
]);

/** One column, as the snapshot holds it. */
export type CatalogColumn = {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly nullable: boolean;
};

/** One foreign key. `columns[i]` references `references[i]`, so the two lists are the same length. */
export type CatalogForeignKey = {
  readonly columns: readonly string[];
  readonly table: string;
  readonly references: readonly string[];
};

/** One table, as the snapshot holds it. */
export type CatalogTable = {
  readonly name: string;
  readonly columns: readonly CatalogColumn[];
  readonly primaryKey: readonly string[];
  readonly foreignKeys: readonly CatalogForeignKey[];
};

/** What compilation is handed: total fields, and a digest over all of them. */
export type CatalogSnapshot = {
  readonly id: string;
  readonly dialect: CatalogDialect;
  readonly tables: readonly CatalogTable[];
  readonly digest: string;
};

/** Why a description is not a catalogue. */
export type CatalogProblemKind =
  | 'not-a-catalog'
  | 'empty-id'
  | 'unknown-dialect'
  | 'empty-catalog'
  | 'duplicate-table'
  | 'empty-table-name'
  | 'no-columns'
  | 'empty-column-name'
  | 'unknown-column-kind'
  | 'duplicate-column'
  | 'empty-primary-key'
  | 'primary-key-not-a-column'
  | 'empty-foreign-key'
  | 'foreign-key-unknown-table'
  | 'foreign-key-unknown-column'
  | 'foreign-key-arity';

/** One sentence per kind, which is the definition of the enum. */
export const CATALOG_PROBLEM_MEANING: Readonly<Record<CatalogProblemKind, string>> = Object.freeze({
  'not-a-catalog': 'the value is not a record, so it describes no catalogue',
  'empty-id': 'a catalogue with no name cannot be named by the artefact compiled from it',
  'unknown-dialect': 'the placeholder syntax of an unknown dialect cannot be produced',
  'empty-catalog': 'a catalogue with no tables compiles nothing, whatever the question',
  'duplicate-table': 'two tables with one name make every reference to that name ambiguous',
  'empty-table-name': 'a table with no name cannot be referenced',
  'no-columns': 'a table with no columns cannot answer anything',
  'empty-column-name': 'a column with no name cannot be selected or filtered',
  'unknown-column-kind': 'a column of unknown kind makes every comparison against it untyped',
  'duplicate-column': 'two columns with one name make every reference to that name ambiguous',
  'empty-primary-key': 'a table with no primary key cannot be identified row by row',
  'primary-key-not-a-column': 'a primary key that names no column identifies nothing',
  'empty-foreign-key': 'a foreign key with no column or no reference constrains nothing',
  'foreign-key-unknown-table': 'a foreign key pointing outside the catalogue cannot be joined',
  'foreign-key-unknown-column': 'a foreign key naming a column the target does not have is void',
  'foreign-key-arity': 'a foreign key whose two sides differ in length is not a mapping',
});

/** The kinds, derived from the map so the two cannot drift. */
export const CATALOG_PROBLEMS: readonly CatalogProblemKind[] = Object.freeze(
  Object.keys(CATALOG_PROBLEM_MEANING) as CatalogProblemKind[],
);

/** One problem, at the path of the value that caused it. */
export type CatalogProblem = {
  readonly path: string;
  readonly kind: CatalogProblemKind;
  readonly detail: string;
};

/** Either a snapshot, or every reason the description is not one. */
export type CatalogReading =
  | { readonly ok: true; readonly snapshot: CatalogSnapshot }
  | { readonly ok: false; readonly problems: readonly CatalogProblem[] };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

/** The question one problem answers: which value, in which way, and why that matters. */
function problem(path: string, kind: CatalogProblemKind, detail: string): CatalogProblem {
  return { path, kind, detail: `${path}: ${detail}. ${CATALOG_PROBLEM_MEANING[kind]}` };
}

/** Problems in path order, so the report is a function of the description and not of its key order. */
function ordered(problems: readonly CatalogProblem[]): readonly CatalogProblem[] {
  return Object.freeze([...problems].sort((a, b) => codePointCompare(a.path, b.path)));
}

function readColumns(value: unknown, path: string, problems: CatalogProblem[]): CatalogColumn[] {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(
      problem(path, 'no-columns', `expected a non-empty list, found ${describe(value)}`),
    );
    return [];
  }
  const columns: CatalogColumn[] = [];
  const seen = new Set<string>();
  for (const [index, element] of value.entries()) {
    const at = `${path}[${index}]`;
    if (!isRecord(element)) {
      problems.push(
        problem(at, 'unknown-column-kind', `expected a record, found ${describe(element)}`),
      );
      continue;
    }
    const name = element['name'];
    if (typeof name !== 'string' || name.trim() === '') {
      problems.push(
        problem(
          `${at}.name`,
          'empty-column-name',
          `expected a non-empty string, found ${describe(name)}`,
        ),
      );
      continue;
    }
    const trimmed = name.trim();
    if (seen.has(trimmed)) {
      problems.push(
        problem(`${at}.name`, 'duplicate-column', `${trimmed} is declared twice in this table`),
      );
      continue;
    }
    seen.add(trimmed);
    const kind = element['kind'];
    if (typeof kind !== 'string' || !COLUMN_KINDS.includes(kind as ColumnKind)) {
      problems.push(
        problem(
          `${at}.kind`,
          'unknown-column-kind',
          `${describe(kind)} is not one of ${COLUMN_KINDS.join(', ')}`,
        ),
      );
      continue;
    }
    // `nullable: false` and an absent `nullable` mean the same thing, so both are written the same
    // way. A snapshot whose digest depended on that spelling would refuse a rebuild for no reason.
    const nullable = element['nullable'] === true;
    columns.push(Object.freeze({ name: trimmed, kind: kind as ColumnKind, nullable }));
  }
  return columns;
}

function readForeignKeys(
  value: unknown,
  path: string,
  problems: CatalogProblem[],
): CatalogForeignKey[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(problem(path, 'empty-foreign-key', `expected a list, found ${describe(value)}`));
    return [];
  }
  const keys: CatalogForeignKey[] = [];
  for (const [index, element] of value.entries()) {
    const at = `${path}[${index}]`;
    if (!isRecord(element)) {
      problems.push(
        problem(at, 'empty-foreign-key', `expected a record, found ${describe(element)}`),
      );
      continue;
    }
    const columns = element['columns'];
    const references = element['references'];
    const table = element['table'];
    if (
      !Array.isArray(columns) ||
      columns.length === 0 ||
      !columns.every((entry) => typeof entry === 'string' && entry.trim() !== '') ||
      !Array.isArray(references) ||
      !references.every((entry) => typeof entry === 'string' && entry.trim() !== '') ||
      typeof table !== 'string' ||
      table.trim() === ''
    ) {
      problems.push(
        problem(at, 'empty-foreign-key', 'a foreign key needs columns, a table and references'),
      );
      continue;
    }
    if (columns.length !== references.length) {
      problems.push(
        problem(
          `${at}.references`,
          'foreign-key-arity',
          `${columns.length} column(s) map to ${references.length} reference(s)`,
        ),
      );
      continue;
    }
    keys.push({
      columns: Object.freeze(columns.map((entry) => (entry as string).trim())),
      table: (table as string).trim(),
      references: Object.freeze(references.map((entry) => (entry as string).trim())),
    });
  }
  return keys;
}

function readTable(
  value: unknown,
  path: string,
  problems: CatalogProblem[],
): CatalogTable | undefined {
  if (!isRecord(value)) {
    problems.push(problem(path, 'empty-table-name', `expected a record, found ${describe(value)}`));
    return undefined;
  }
  const name = value['name'];
  const tableName = typeof name === 'string' ? name.trim() : '';
  // A nameless table is still read for its columns and key, because the repairs are independent and a
  // reader that stopped at the name would take one round trip per defect.
  if (tableName === '') {
    problems.push(
      problem(
        `${path}.name`,
        'empty-table-name',
        `expected a non-empty string, found ${describe(name)}`,
      ),
    );
  }
  const columns = readColumns(value['columns'], `${path}.columns`, problems);
  const foreignKeys = readForeignKeys(value['foreignKeys'], `${path}.foreignKeys`, problems);
  const primaryKey = value['primaryKey'];
  const key: string[] = [];
  if (!Array.isArray(primaryKey) || primaryKey.length === 0) {
    problems.push(
      problem(
        `${path}.primaryKey`,
        'empty-primary-key',
        `expected a non-empty list, found ${describe(primaryKey)}`,
      ),
    );
  } else {
    const declared = new Set(columns.map((column) => column.name));
    for (const [index, entry] of primaryKey.entries()) {
      if (typeof entry !== 'string' || !declared.has(entry.trim())) {
        problems.push(
          problem(
            `${path}.primaryKey[${index}]`,
            'primary-key-not-a-column',
            `${describe(entry)} names no declared column`,
          ),
        );
        continue;
      }
      key.push(entry.trim());
    }
  }
  return {
    name: tableName,
    columns,
    primaryKey: key,
    foreignKeys,
  };
}

/**
 * Check the foreign keys against the tables they name.
 *
 * Separate from `readTable` because a table may reference one that appears later in the description,
 * and a reader that refused forward references would force every caller to sort its own input in an
 * order the format never promised.
 */
function checkReferences(
  tables: readonly CatalogTable[],
  paths: ReadonlyMap<string, string>,
  problems: CatalogProblem[],
): void {
  const byName = new Map(tables.map((table) => [table.name, table]));
  for (const table of tables) {
    // Every table here has a path: a nameless one was skipped before the map was filled.
    const path = paths.get(table.name) as string;
    for (const [index, key] of table.foreignKeys.entries()) {
      const at = `${path}.foreignKeys[${index}]`;
      const target = byName.get(key.table);
      if (target === undefined) {
        problems.push(
          problem(
            `${at}.table`,
            'foreign-key-unknown-table',
            `${key.table} is not a table in this catalogue`,
          ),
        );
        continue;
      }
      const declared = new Set(target.columns.map((column) => column.name));
      for (const [position, reference] of key.references.entries()) {
        if (!declared.has(reference)) {
          problems.push(
            problem(
              `${at}.references[${position}]`,
              'foreign-key-unknown-column',
              `${key.table} has no column ${reference}`,
            ),
          );
        }
      }
    }
  }
}

/** The digest of a catalogue's content, with the ordering the snapshot guarantees. */
function digestOf(dialect: CatalogDialect, tables: readonly CatalogTable[]): string {
  return sha256Hex(canonicalJson({ dialect, tables }));
}

/**
 * Read a description as a catalogue, or say why it is not one.
 *
 * Takes `unknown` because a catalogue arrives as parsed JSON from a file, an introspection script or
 * a customer's own build step. A caller whose type already said `CatalogInput` would have pre-approved
 * every `kind` string this function exists to refuse.
 */
export function declareCatalog(description: unknown): CatalogReading {
  if (!isRecord(description)) {
    return {
      ok: false,
      problems: ordered([
        problem('$', 'not-a-catalog', `expected a record, found ${describe(description)}`),
      ]),
    };
  }
  const problems: CatalogProblem[] = [];
  const id = description['id'];
  if (typeof id !== 'string' || id.trim() === '') {
    problems.push(
      problem('$.id', 'empty-id', `expected a non-empty string, found ${describe(id)}`),
    );
  }
  const dialect = description['dialect'];
  if (typeof dialect !== 'string' || !CATALOG_DIALECTS.includes(dialect as CatalogDialect)) {
    problems.push(
      problem(
        '$.dialect',
        'unknown-dialect',
        `${describe(dialect)} is not one of ${CATALOG_DIALECTS.join(', ')}`,
      ),
    );
  }
  const rawTables = description['tables'];
  const tables: CatalogTable[] = [];
  const paths = new Map<string, string>();
  if (!Array.isArray(rawTables) || rawTables.length === 0) {
    problems.push(
      problem(
        '$.tables',
        'empty-catalog',
        `expected a non-empty list, found ${describe(rawTables)}`,
      ),
    );
  } else {
    const seen = new Set<string>();
    for (const [index, element] of rawTables.entries()) {
      const path = `$.tables[${index}]`;
      const table = readTable(element, path, problems);
      if (table === undefined) continue;
      if (table.name === '') continue;
      if (seen.has(table.name)) {
        problems.push(
          problem(`${path}.name`, 'duplicate-table', `${table.name} is declared twice`),
        );
        continue;
      }
      seen.add(table.name);
      paths.set(table.name, path);
      tables.push(table);
    }
  }
  checkReferences(tables, paths, problems);
  if (problems.length > 0) return { ok: false, problems: ordered(problems) };

  // Sorted here once, so every consumer downstream may assume the order rather than re-deriving it.
  const sorted = [...tables]
    .sort((a, b) => codePointCompare(a.name, b.name))
    .map((table) =>
      Object.freeze({
        name: table.name,
        columns: table.columns,
        primaryKey: table.primaryKey,
        foreignKeys: Object.freeze(
          [...table.foreignKeys].sort(
            (a, b) =>
              codePointCompare(a.table, b.table) ||
              codePointCompare(a.columns.join(','), b.columns.join(',')),
          ),
        ),
      }),
    );
  return {
    ok: true,
    snapshot: Object.freeze({
      id: (id as string).trim(),
      dialect: dialect as CatalogDialect,
      tables: Object.freeze(sorted),
      digest: digestOf(dialect as CatalogDialect, sorted),
    }),
  };
}

/**
 * Whether a snapshot still describes the catalogue it claims to.
 *
 * A snapshot is an ordinary object, and JSON round-tripping or a careless spread can change one
 * without changing `digest`. Recomputing is the only way to notice, and noticing matters because
 * `provenance.ts` trusts `digest` to prove that an artefact was compiled against this content.
 */
export function verifyCatalog(snapshot: CatalogSnapshot): boolean {
  return digestOf(snapshot.dialect, snapshot.tables) === snapshot.digest;
}

/** The tables of a snapshot, by name. Built once per compile rather than once per lookup. */
export function tableIndex(snapshot: CatalogSnapshot): ReadonlyMap<string, CatalogTable> {
  return new Map(snapshot.tables.map((table) => [table.name, table]));
}
