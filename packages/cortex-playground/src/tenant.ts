/**
 * The tenant rule shared by every portal reader: one normaliser, so no reader invents its own
 * default or forgets to trim a configured label.
 *
 * A portal credential may name the tenant its ingestion is marked with
 * (`PortalCredential.tenant`); the `SourceRef.tenant` handed to `cortex-io` carries that label
 * through every decode, so two callers of one server never share a tenant by accident. An absent
 * or blank label falls back to `portal`, which is what an open loopback server reads as.
 */

/** The tenant an ingestion is marked with when the caller names none. */
export const PORTAL_TENANT = 'portal';

/**
 * The tenant an ingestion is marked with: the caller's trimmed label, or {@link PORTAL_TENANT}
 * when it is absent or blank.
 */
export function portalTenant(tenant?: string): string {
  if (tenant === undefined) return PORTAL_TENANT;
  const trimmed = tenant.trim();
  return trimmed === '' ? PORTAL_TENANT : trimmed;
}
