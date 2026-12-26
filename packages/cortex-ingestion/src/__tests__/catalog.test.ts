/**
 * The physical catalogue: column kinds, nulls, distinct counts, order statistics and top values.
 */
import { describe, expect, it } from 'vitest';
import { profileTable } from '../catalog/catalog.js';

describe('profileTable', () => {
  it('measures kinds, nulls, distinct values and top values per column', () => {
    const catalog = profileTable('orders.csv', 'hash', [
      { id: '1', amount: '10', when: '2025-01-02', paid: 'true', note: 'alpha' },
      { id: '2', amount: '2', when: '2024-12-31', paid: 'false', note: 'beta' },
      { id: '3', amount: '', when: '2025-01-01', paid: 'true', note: '' },
      { id: '4', amount: '2', when: '2025-01-02', paid: 'true', note: 'alpha' },
    ]);
    expect(catalog.table).toBe('orders.csv');
    expect(catalog.sourceHash).toBe('hash');
    expect(catalog.rows).toBe(4);
    expect(catalog.columns.map((column) => column.name)).toEqual([
      'amount',
      'id',
      'note',
      'paid',
      'when',
    ]);
    const amount = catalog.columns[0];
    expect(amount).toMatchObject({
      kind: 'numeric',
      rows: 4,
      nulls: 1,
      distinct: 2,
      min: '2',
      max: '10',
      top: [
        { value: '2', count: 2 },
        { value: '10', count: 1 },
      ],
    });
    expect(catalog.columns[2]).toMatchObject({ kind: 'text', nulls: 1, distinct: 2 });
    expect(catalog.columns[2]?.['min']).toBeUndefined();
    expect(catalog.columns[3]).toMatchObject({ kind: 'boolean', min: 'false', max: 'true' });
    expect(catalog.columns[4]).toMatchObject({
      kind: 'date',
      min: '2024-12-31',
      max: '2025-01-02',
    });
  });

  it('reports an empty column as empty with no order statistics', () => {
    const catalog = profileTable('t', 'h', [{ a: '' }, { a: '' }]);
    expect(catalog.columns[0]).toEqual({
      name: 'a',
      kind: 'empty',
      rows: 2,
      nulls: 2,
      distinct: 0,
      top: [],
    });
  });

  it('counts a key missing from a row as a null', () => {
    const catalog = profileTable('t', 'h', [{ a: '1' }, { b: '2' }]);
    const a = catalog.columns.find((column) => column.name === 'a');
    expect(a).toMatchObject({ rows: 2, nulls: 1, distinct: 1 });
  });

  it('falls back to text once a column mixes kinds', () => {
    const mixed = profileTable('t', 'h', [{ v: '1' }, { v: 'x' }, { v: '2.5' }]);
    expect(mixed.columns[0]).toMatchObject({ kind: 'text', distinct: 3 });
    const sticky = profileTable('t', 'h', [{ v: 'x' }, { v: '1' }, { v: 'true' }]);
    expect(sticky.columns[0]).toMatchObject({ kind: 'text' });
  });

  it('breaks equal frequencies by value and keeps only the top three', () => {
    const catalog = profileTable('t', 'h', [
      { v: 'c' },
      { v: 'b' },
      { v: 'a' },
      { v: 'a' },
      { v: 'b' },
      { v: 'c' },
      { v: 'd' },
    ]);
    expect(catalog.columns[0]?.top).toEqual([
      { value: 'a', count: 2 },
      { value: 'b', count: 2 },
      { value: 'c', count: 2 },
    ]);
  });

  it('handles a table with no rows', () => {
    const catalog = profileTable('empty', 'h', []);
    expect(catalog).toEqual({ table: 'empty', sourceHash: 'h', rows: 0, columns: [] });
  });
});
