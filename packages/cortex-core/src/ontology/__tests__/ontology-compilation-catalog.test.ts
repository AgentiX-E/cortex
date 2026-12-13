import { describe, expect, it } from 'vitest';

import {
  CATALOG_PROBLEMS,
  CATALOG_PROBLEM_MEANING,
  declareCatalog,
  tableIndex,
  verifyCatalog,
  type CatalogProblemKind,
} from '../compilation/catalog.js';
import { SHOP_INPUT, ZOO_INPUT, shop } from './fixtures/compilation.js';

/** The kinds a reading reported, in order. */
function kindsOf(problems: readonly { kind: CatalogProblemKind }[]): string[] {
  return problems.map((problem) => problem.kind);
}

function complain(description: unknown): readonly { kind: CatalogProblemKind; detail: string }[] {
  const reading = declareCatalog(description);
  if (reading.ok) throw new Error('expected a refusal');
  return reading.problems;
}

describe('declareCatalog', () => {
  it('reads the shop fixture and sorts its tables by name', () => {
    const snapshot = shop();
    expect(snapshot.tables.map((table) => table.name)).toEqual([
      'customers',
      'order_items',
      'orders',
      'products',
    ]);
    expect(snapshot.id).toBe('shop');
    expect(snapshot.dialect).toBe('postgres');
  });

  it('normalises an absent nullable to false and keeps an explicit true', () => {
    const snapshot = shop();
    const customers = tableIndex(snapshot).get('customers');
    expect(customers?.columns.map((column) => [column.name, column.nullable])).toEqual([
      ['id', false],
      ['email', false],
      ['region', true],
    ]);
  });

  it('treats nullable: false and an absent nullable as the same content', () => {
    const explicit = declareCatalog({
      ...SHOP_INPUT,
      tables: SHOP_INPUT.tables.map((table) => ({
        ...table,
        columns: table.columns.map((column) => ({
          ...column,
          nullable: (column as { nullable?: boolean }).nullable ?? false,
        })),
      })),
    });
    if (!explicit.ok) throw new Error('expected a snapshot');
    // A rebuild that spells the default differently is the same catalogue, so it must not invalidate
    // every artefact compiled against the previous spelling.
    expect(explicit.snapshot.digest).toBe(shop().digest);
  });

  it('orders foreign keys by target then columns, so the digest does not depend on declaration order', () => {
    const reversed = declareCatalog({
      ...SHOP_INPUT,
      tables: SHOP_INPUT.tables.map((table) =>
        table.name === 'order_items' && table.foreignKeys !== undefined
          ? { ...table, foreignKeys: [...table.foreignKeys].reverse() }
          : table,
      ),
    });
    if (!reversed.ok) throw new Error('expected a snapshot');
    expect(reversed.snapshot.digest).toBe(shop().digest);
  });

  it('gives the same digest to two declarations of the same content', () => {
    const again = declareCatalog(JSON.parse(JSON.stringify(SHOP_INPUT)) as unknown);
    if (!again.ok) throw new Error('expected a snapshot');
    expect(again.snapshot.digest).toBe(shop().digest);
    expect(again.snapshot.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives a different digest when content moves and keeps it when only the name moves', () => {
    const renamed = declareCatalog({ ...SHOP_INPUT, id: 'shop-2' });
    if (!renamed.ok) throw new Error('expected a snapshot');
    expect(renamed.snapshot.digest).toBe(shop().digest);
    const widened = declareCatalog({
      ...SHOP_INPUT,
      tables: SHOP_INPUT.tables.map((table) =>
        table.name === 'products'
          ? { ...table, columns: [...table.columns, { name: 'sku', kind: 'text' }] }
          : table,
      ),
    });
    if (!widened.ok) throw new Error('expected a snapshot');
    expect(widened.snapshot.digest).not.toBe(shop().digest);
  });

  it('refuses a value that is not a record', () => {
    expect(kindsOf(complain([SHOP_INPUT]))).toEqual(['not-a-catalog']);
    expect(kindsOf(complain(null))).toEqual(['not-a-catalog']);
  });

  it('refuses an empty name and an unknown dialect', () => {
    expect(kindsOf(complain({ ...SHOP_INPUT, id: '  ' }))).toEqual(['empty-id']);
    expect(kindsOf(complain({ ...SHOP_INPUT, id: 7 }))).toEqual(['empty-id']);
    expect(kindsOf(complain({ ...SHOP_INPUT, dialect: 'oracle' }))).toEqual(['unknown-dialect']);
  });

  it('refuses a catalogue with no tables', () => {
    expect(kindsOf(complain({ ...SHOP_INPUT, tables: [] }))).toEqual(['empty-catalog']);
    expect(kindsOf(complain({ ...SHOP_INPUT, tables: 'orders' }))).toEqual(['empty-catalog']);
  });

  it('refuses two tables with one name', () => {
    const problems = complain({
      ...SHOP_INPUT,
      tables: [SHOP_INPUT.tables[0], SHOP_INPUT.tables[0]],
    });
    expect(kindsOf(problems)).toEqual(['duplicate-table']);
  });

  it('refuses a table that is not a record, and one with no name', () => {
    expect(kindsOf(complain({ ...SHOP_INPUT, tables: ['orders'] }))).toEqual(['empty-table-name']);
    expect(
      kindsOf(complain({ ...SHOP_INPUT, tables: [{ name: '  ', columns: [], primaryKey: [] }] })),
    ).toEqual(['no-columns', 'empty-table-name', 'empty-primary-key']);
  });

  it('refuses a table with no columns, and a column with no name', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [{ name: 't', columns: [], primaryKey: ['id'] }],
        }),
      ),
    ).toEqual(['no-columns', 'primary-key-not-a-column']);
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [{ name: 't', columns: [{ name: '', kind: 'text' }], primaryKey: [] }],
        }),
      ),
    ).toContain('empty-column-name');
  });

  it('refuses a table whose name is not a string, and still reads its columns', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [{ name: 7, columns: [{ name: 'id', kind: 'text' }], primaryKey: ['id'] }],
        }),
      ),
    ).toEqual(['empty-table-name']);
  });

  it('refuses a column of unknown kind and a repeated column', () => {
    const unknownKind = complain({
      ...SHOP_INPUT,
      tables: [{ name: 't', columns: [{ name: 'id', kind: 'blob' }], primaryKey: ['id'] }],
    });
    expect(kindsOf(unknownKind)).toEqual(['unknown-column-kind', 'primary-key-not-a-column']);
    const repeated = complain({
      ...SHOP_INPUT,
      tables: [
        {
          name: 't',
          columns: [
            { name: 'id', kind: 'text' },
            { name: 'id', kind: 'text' },
          ],
          primaryKey: ['id'],
        },
      ],
    });
    expect(kindsOf(repeated)).toEqual(['duplicate-column']);
  });

  it('refuses a column entry that is not a record', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [{ name: 't', columns: ['id'], primaryKey: ['id'] }],
        }),
      ),
    ).toEqual(['unknown-column-kind', 'primary-key-not-a-column']);
  });

  it('refuses a primary key that names nothing', () => {
    const problems = complain({
      ...SHOP_INPUT,
      tables: [{ name: 't', columns: [{ name: 'id', kind: 'text' }], primaryKey: ['missing', 7] }],
    });
    expect(kindsOf(problems)).toEqual(['primary-key-not-a-column', 'primary-key-not-a-column']);
    expect(problems[0]?.detail).toContain('$.tables[0].primaryKey[0]');
    expect(problems[1]?.detail).toContain('$.tables[0].primaryKey[1]');
  });

  it('refuses a foreign key that is not a list, and one that is not a record', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [
            {
              name: 't',
              columns: [{ name: 'id', kind: 'text' }],
              primaryKey: ['id'],
              foreignKeys: 'x',
            },
          ],
        }),
      ),
    ).toEqual(['empty-foreign-key']);
    expect(
      kindsOf(
        complain({
          ...SHOP_INPUT,
          tables: [
            {
              name: 't',
              columns: [{ name: 'id', kind: 'text' }],
              primaryKey: ['id'],
              foreignKeys: ['x'],
            },
          ],
        }),
      ),
    ).toEqual(['empty-foreign-key']);
  });

  it('refuses a foreign key with a missing side or mismatched arity', () => {
    const incomplete = complain({
      ...SHOP_INPUT,
      tables: [
        { name: 't', columns: [{ name: 'id', kind: 'text' }], primaryKey: ['id'] },
        {
          name: 'u',
          columns: [{ name: 'a', kind: 'text' }],
          primaryKey: ['a'],
          foreignKeys: [{ columns: ['a'], table: 't', references: [] }],
        },
      ],
    });
    expect(kindsOf(incomplete)).toEqual(['foreign-key-arity']);
    const blank = complain({
      ...SHOP_INPUT,
      tables: [
        {
          name: 't',
          columns: [{ name: 'id', kind: 'text' }],
          primaryKey: ['id'],
          foreignKeys: [{ columns: [''], table: '', references: ['id'] }],
        },
      ],
    });
    expect(kindsOf(blank)).toEqual(['empty-foreign-key']);
  });

  it('refuses a foreign key pointing outside the catalogue and one naming a column that is not there', () => {
    const outside = complain({
      ...SHOP_INPUT,
      tables: [
        {
          name: 't',
          columns: [{ name: 'id', kind: 'text' }],
          primaryKey: ['id'],
          foreignKeys: [{ columns: ['id'], table: 'elsewhere', references: ['id'] }],
        },
      ],
    });
    expect(kindsOf(outside)).toEqual(['foreign-key-unknown-table']);
    const missing = complain({
      ...SHOP_INPUT,
      tables: [
        { name: 't', columns: [{ name: 'id', kind: 'text' }], primaryKey: ['id'] },
        {
          name: 'u',
          columns: [{ name: 'a', kind: 'text' }],
          primaryKey: ['a'],
          foreignKeys: [{ columns: ['a'], table: 't', references: ['nope'] }],
        },
      ],
    });
    expect(kindsOf(missing)).toEqual(['foreign-key-unknown-column']);
  });

  it('reports problems in path order, whatever order the fields arrived in', () => {
    const problems = complain({
      dialect: 'oracle',
      tables: [{ name: '', columns: [], primaryKey: [] }],
      id: '',
    });
    expect(problems.map((problem) => problem.detail.split(':')[0])).toEqual([
      '$.dialect',
      '$.id',
      '$.tables[0].columns',
      '$.tables[0].name',
      '$.tables[0].primaryKey',
    ]);
  });

  it('names one sentence per problem kind, and no kind without one', () => {
    expect(CATALOG_PROBLEMS).toHaveLength(Object.keys(CATALOG_PROBLEM_MEANING).length);
    for (const kind of CATALOG_PROBLEMS) {
      expect(CATALOG_PROBLEM_MEANING[kind]).toMatch(/\S/);
    }
  });
});

describe('verifyCatalog', () => {
  it('accepts the snapshot it produced', () => {
    expect(verifyCatalog(shop())).toBe(true);
  });

  it('refuses a snapshot whose tables were edited after the digest was taken', () => {
    const snapshot = shop();
    const edited = { ...snapshot, tables: snapshot.tables.slice(1) };
    expect(verifyCatalog(edited)).toBe(false);
    // A digest that travelled with the object is what makes the edit visible; without this check the
    // edited snapshot would be indistinguishable from the original to every caller downstream.
    expect(edited.digest).toBe(snapshot.digest);
  });
});

describe('tableIndex', () => {
  it('indexes every table by name, including the zoo fixture', () => {
    const snapshot = shop();
    expect([...tableIndex(snapshot).keys()].sort()).toEqual([
      'customers',
      'order_items',
      'orders',
      'products',
    ]);
    expect(tableIndex(shop()).get('orders')?.primaryKey).toEqual(['id']);
    expect(declareCatalog(ZOO_INPUT).ok).toBe(true);
  });
});
