/**
 * Per-tenant file names for the portal's durable stores.
 *
 * The approval queue and the memory-card replica are each one JSON file per tenant, because a
 * tenant boundary that only filters a shared file is one bug away from leaking another tenant's
 * records: a list route that forgets a filter still reads only its own file. The base path is the
 * `portal` tenant's file, which is what an open loopback server or a credential without a tenant
 * label reads, so every existing deployment keeps its file. Any other tenant gets a sibling file
 * whose suffix is the URL-safe base64 of the tenant label: injective, filesystem-safe and
 * independent of case folding on the host filesystem.
 */

import { PORTAL_TENANT, portalTenant } from '../tenant.js';

/** The file one tenant's state lives in: the base file for `portal`, a sibling file otherwise. */
export function tenantFile(file: string, tenant: string): string {
  const resolved = portalTenant(tenant);
  if (resolved === PORTAL_TENANT) return file;
  const encoded = Buffer.from(resolved, 'utf8').toString('base64url');
  return `${file}.${encoded}.json`;
}
