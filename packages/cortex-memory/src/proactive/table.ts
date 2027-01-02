/**
 * Table helpers shared by the proactive and session stores.
 *
 * ## Why a schema marker row
 *
 * `Storage` has no "create table" call: a table is a name rows are written under. The profiles
 * still need the spec's contract — a profile that has not been switched on must not create its
 * tables, and a read against a table that was never ensured is a named error rather than an empty
 * list that looks like "no data". Each table therefore carries one marker row under a reserved
 * key recording the store schema; `ensureTables()` writes it, every read checks it, and the marker
 * is filtered out of row reads by its `kind` discriminator.
 */

import type { Storage } from '@agentix-e/cortex-core';

/** The `kind` field of a schema marker row; data rows never carry it. */
export const SCHEMA_MARKER_KIND = 'schema' as const;

/** Reserved key of the marker row inside every table. */
export const SCHEMA_MARKER_KEY = '__schema__';

/** The schema version of the three proactive tables. */
export const PROACTIVE_STORE_SCHEMA = 'cortex.proactive.store/1';
/** The schema version of the session and skill tables. */
export const SESSION_STORE_SCHEMA = 'cortex.session.store/1';

/** A marker row as stored. */
export type SchemaMarker = {
  readonly kind: typeof SCHEMA_MARKER_KIND;
  readonly schema: string;
  readonly table: string;
};

/** Whether a stored value is the table's schema marker. */
export function isSchemaMarker(value: unknown): value is SchemaMarker {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === SCHEMA_MARKER_KIND
  );
}

/** Create the table's marker, refusing a marker written under a different schema. */
export async function ensureTable(
  store: Storage,
  table: string,
  schema: string,
  makeError: (message: string) => Error,
): Promise<void> {
  const existing = await store.get<SchemaMarker>(table, SCHEMA_MARKER_KEY);
  if (existing !== undefined && existing.schema !== schema) {
    throw makeError(`table ${table} carries schema ${String(existing.schema)}; expected ${schema}`);
  }
  await store.put(table, SCHEMA_MARKER_KEY, { kind: SCHEMA_MARKER_KIND, schema, table });
}

/** Require that a table was ensured, raising the caller's closed error otherwise. */
export async function requireTable(
  store: Storage,
  table: string,
  makeError: (message: string) => Error,
): Promise<void> {
  const existing = await store.get<SchemaMarker>(table, SCHEMA_MARKER_KEY);
  if (existing === undefined) {
    throw makeError(`table ${table} is missing; call ensureTables() before use`);
  }
}

/** Deterministic string ordering for ids and names. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Read every data row of a table, skipping its schema marker. */
export async function readRows<T>(store: Storage, table: string): Promise<T[]> {
  const rows = await store.query<unknown>(table);
  return rows.filter((row) => !isSchemaMarker(row)) as T[];
}
