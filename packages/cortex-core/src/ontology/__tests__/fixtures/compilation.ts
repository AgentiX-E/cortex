/**
 * The two catalogues the compilation tests are written against.
 *
 * `SHOP` is the shape a real schema has: a customer, their orders, the products in them, and one
 * junction table that is a genuine many-to-many. It is used by every test that is about *compiling
 * something*, so the tests differ only in the thing they are testing.
 *
 * `ZOO` exists for the bridge classifier: one table per reason the classifier can return, so a reason
 * that stops being reachable fails a test rather than quietly disappearing from the enum.
 */

import { declareCatalog, type CatalogSnapshot } from '../../compilation/catalog.js';

export const SHOP_INPUT = {
  id: 'shop',
  dialect: 'postgres',
  tables: [
    {
      name: 'customers',
      columns: [
        { name: 'id', kind: 'uuid' },
        { name: 'email', kind: 'text' },
        { name: 'region', kind: 'text', nullable: true },
      ],
      primaryKey: ['id'],
    },
    {
      name: 'orders',
      columns: [
        { name: 'id', kind: 'uuid' },
        { name: 'customer_id', kind: 'uuid' },
        { name: 'status', kind: 'text' },
        { name: 'total', kind: 'real' },
      ],
      primaryKey: ['id'],
      foreignKeys: [{ columns: ['customer_id'], table: 'customers', references: ['id'] }],
    },
    {
      name: 'order_items',
      columns: [
        { name: 'order_id', kind: 'uuid' },
        { name: 'product_id', kind: 'uuid' },
        { name: 'quantity', kind: 'integer' },
      ],
      primaryKey: ['order_id', 'product_id'],
      foreignKeys: [
        { columns: ['order_id'], table: 'orders', references: ['id'] },
        { columns: ['product_id'], table: 'products', references: ['id'] },
      ],
    },
    {
      name: 'products',
      columns: [
        { name: 'id', kind: 'uuid' },
        { name: 'name', kind: 'text' },
        { name: 'price', kind: 'real' },
      ],
      primaryKey: ['id'],
    },
  ],
};

export const ZOO_INPUT = {
  id: 'zoo',
  dialect: 'sqlite',
  tables: [
    { name: 'alpha', columns: [{ name: 'id', kind: 'integer' }], primaryKey: ['id'] },
    { name: 'beta', columns: [{ name: 'id', kind: 'integer' }], primaryKey: ['id'] },
    {
      name: 'zoo_bridge',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
      ],
      primaryKey: ['alpha_id', 'beta_id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'beta', references: ['id'] },
      ],
    },
    {
      name: 'zoo_pair',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
      ],
      primaryKey: ['alpha_id', 'beta_id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'alpha', references: ['id'] },
      ],
    },
    {
      name: 'zoo_overlap',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
      ],
      primaryKey: ['alpha_id', 'beta_id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['alpha_id'], table: 'beta', references: ['id'] },
      ],
    },
    {
      name: 'zoo_key_in_second',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
      ],
      primaryKey: ['beta_id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'beta', references: ['id'] },
      ],
    },
    {
      name: 'zoo_surrogate',
      columns: [
        { name: 'id', kind: 'integer' },
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
      ],
      primaryKey: ['id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'beta', references: ['id'] },
      ],
    },
    {
      name: 'zoo_not_covered',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
        { name: 'note', kind: 'text' },
      ],
      primaryKey: ['alpha_id', 'beta_id', 'note'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'beta', references: ['id'] },
      ],
    },
    {
      name: 'zoo_ternary',
      columns: [
        { name: 'alpha_id', kind: 'integer' },
        { name: 'beta_id', kind: 'integer' },
        { name: 'gamma_id', kind: 'integer' },
      ],
      primaryKey: ['alpha_id', 'beta_id', 'gamma_id'],
      foreignKeys: [
        { columns: ['alpha_id'], table: 'alpha', references: ['id'] },
        { columns: ['beta_id'], table: 'beta', references: ['id'] },
        { columns: ['gamma_id'], table: 'alpha', references: ['id'] },
      ],
    },
    {
      name: 'zoo_child',
      columns: [
        { name: 'id', kind: 'integer' },
        { name: 'alpha_id', kind: 'integer' },
      ],
      primaryKey: ['id'],
      foreignKeys: [{ columns: ['alpha_id'], table: 'alpha', references: ['id'] }],
    },
  ],
};

/** The shop snapshot, declared through the same call a caller uses. */
export function shop(): CatalogSnapshot {
  const reading = declareCatalog(SHOP_INPUT);
  if (!reading.ok)
    throw new Error(`the shop fixture does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.snapshot;
}

/** The zoo snapshot, declared through the same call a caller uses. */
export function zoo(): CatalogSnapshot {
  const reading = declareCatalog(ZOO_INPUT);
  if (!reading.ok)
    throw new Error(`the zoo fixture does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.snapshot;
}

/** The vocabulary the shop tests compile. Only the terms each test needs are declared. */
export const SHOP_VOCABULARY = {
  id: 'shop-vocabulary',
  terms: [
    {
      iri: 'https://cortex.example/shop#Customer',
      label: 'customer',
      synonyms: ['client', 'buyer'],
      kind: 'entity',
      relation: 'customers',
    },
    {
      iri: 'https://cortex.example/shop#Order',
      label: 'order',
      synonyms: ['purchase'],
      kind: 'entity',
      relation: 'orders',
    },
    {
      iri: 'https://cortex.example/shop#Region',
      label: 'region',
      kind: 'attribute',
      relation: 'customers',
      attribute: 'region',
    },
    {
      iri: 'https://cortex.example/shop#Total',
      label: 'total',
      synonyms: ['amount'],
      kind: 'attribute',
      relation: 'orders',
      attribute: 'total',
    },
    {
      iri: 'https://cortex.example/shop#InProduct',
      label: 'contains',
      kind: 'relation',
      relation: 'order_items',
    },
  ],
};

/** A policy granting one role one table, which every authorisation test starts from. */
export const POLICY = [
  { role: 'analyst', table: 'orders', operations: ['aggregate', 'read'] as const },
  { role: 'analyst', table: 'customers', operations: ['read'] as const },
];
