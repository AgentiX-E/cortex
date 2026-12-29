/**
 * Portal authentication: an optional HTTP Basic gate in front of every route, and the binding rule
 * that makes it unskippable beyond loopback.
 *
 * ## Why HTTP Basic and not a bearer token
 *
 * The portal is script-free by contract: a person uploads a file by submitting a plain HTML form,
 * and the browser owns the request. A bearer token has to be attached by a client that runs code,
 * so a script-free page cannot present one, and a token in a query string would land in browser
 * history, proxy logs and `Referer` headers. HTTP Basic is the one credential a browser can send on
 * its own: the first request without it is answered `401` with a challenge, the browser prompts,
 * and every later navigation and form submission carries the header. The same header is what an
 * API client sets, so one check covers both the pages and the JSON routes.
 *
 * ## What is compared, and how
 *
 * A presented `user:password` is compared against each configured credential by an HMAC-SHA256
 * digest under a per-process random key with `timingSafeEqual`, so the comparison leaks neither
 * the password length nor where two strings first differ, and every credential is compared before
 * the decision is taken. The password is compared as a whole; a user that matches with the wrong
 * password is a refusal, not a different answer, so the gate does not tell a caller which half was
 * wrong. The HMAC key is generated when the module loads and never leaves the process: the digest
 * exists only to give two values one length for a constant-time comparison, not to store a
 * password hash, and the random key keeps the comparison value useless to anyone who reads it.
 *
 * ## Scopes and tenants
 *
 * A credential may carry `scopes` and a `tenant`. Each scope names a band of the surface:
 * `read` covers `GET` and `HEAD`, `write` covers every other method except the proposal decision
 * routes, and `decide` covers those decision routes — recording an approve or deny over a proposed
 * answer is a human review authority, so a credential that may upload files does not thereby gain
 * it. A credential without `scopes` (or with an empty list) carries all three, and a credential
 * without `tenant` is marked with its own user name, so two configured users never share one
 * `SourceRef.tenant` by accident.
 *
 * ## Why the binding rule exists
 *
 * Authentication is optional so the loopback development portal keeps working without setup. That
 * default would become a vulnerability the moment a host bound the server to another interface, so
 * `startPlaygroundServer` refuses a non-loopback host without `auth`: the gate is configuration,
 * but leaving it off on a reachable address is not a decision this server is willing to take for
 * the caller.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** The bands of the portal surface a credential may be admitted to. */
export type PortalScope = 'read' | 'write' | 'decide';

/** The scopes a credential carries when it does not name its own. */
export const DEFAULT_PORTAL_SCOPES: readonly PortalScope[] = Object.freeze([
  'read',
  'write',
  'decide',
]);

/** One credential the gate accepts. */
export type PortalCredential = {
  readonly user: string;
  readonly password: string;
  /** The tenant marking every ingestion this credential performs; defaults to the user name. */
  readonly tenant?: string;
  /** The scopes this credential may use; absent or empty means {@link DEFAULT_PORTAL_SCOPES}. */
  readonly scopes?: readonly PortalScope[];
};

/** What the gate needs: the credentials and, optionally, the realm the browser shows in its prompt. */
export type PortalAuth = {
  readonly realm?: string;
  readonly credentials: readonly PortalCredential[];
};

/** The authenticated caller: who it is, which tenant it reads as and what it may do. */
export type PortalIdentity = {
  readonly user: string;
  readonly tenant: string;
  readonly scopes: readonly PortalScope[];
};

/** The realm named when `auth.realm` is absent. */
export const DEFAULT_PORTAL_REALM = 'cortex-playground';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/** The per-process key the comparison digest is computed under; it is never persisted. */
const COMPARISON_KEY = randomBytes(32);

function digest(text: string): Buffer {
  return createHmac('sha256', COMPARISON_KEY).update(text, 'utf8').digest();
}

/**
 * The HMAC-SHA256 digest of the `user:password` an `Authorization` header presents, or `undefined`
 * when the header is not a well-formed Basic pair.
 *
 * The header must be `Basic` with a base64 `user:password` payload (the scheme is compared
 * case-insensitively, as RFC 7617 requires); a missing header, another scheme, a malformed or
 * non-decodable payload, an empty user or an empty password is a refusal.
 */
function presentedDigest(header: string | undefined): Buffer | undefined {
  if (header === undefined) return undefined;
  const match = /^Basic[ \t]+([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
  if (match === null) return undefined;
  const decoded = Buffer.from(match[1] as string, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon <= 0) return undefined;
  const user = decoded.slice(0, colon);
  const password = decoded.slice(colon + 1);
  if (password === '') return undefined;
  return digest(`${user}:${password}`);
}

function identityOf(credential: PortalCredential): PortalIdentity {
  const tenant = credential.tenant === undefined ? '' : credential.tenant.trim();
  const scopes =
    credential.scopes === undefined || credential.scopes.length === 0
      ? DEFAULT_PORTAL_SCOPES
      : Object.freeze([...credential.scopes]);
  return Object.freeze({
    user: credential.user,
    tenant: tenant === '' ? credential.user : tenant,
    scopes,
  });
}

/**
 * Identify the caller behind one `Authorization` header, or `undefined` when it presents no
 * configured credential.
 *
 * Every configured credential is compared before the decision is taken, so the time spent does
 * not depend on which credential matched or where two secrets first differ.
 */
export function authenticatePortal(
  auth: PortalAuth,
  header: string | undefined,
): PortalIdentity | undefined {
  const presented = presentedDigest(header);
  if (presented === undefined) return undefined;
  let matched: PortalCredential | undefined;
  for (const credential of auth.credentials) {
    const expected = digest(`${credential.user}:${credential.password}`);
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) {
      matched = credential;
    }
  }
  return matched === undefined ? undefined : identityOf(matched);
}

/**
 * Decide whether one `Authorization` header satisfies the gate.
 */
export function authorizePortal(auth: PortalAuth, header: string | undefined): boolean {
  return authenticatePortal(auth, header) !== undefined;
}

/** Whether an authenticated identity carries `scope`. */
export function hasPortalScope(identity: PortalIdentity, scope: PortalScope): boolean {
  return identity.scopes.includes(scope);
}

/** The `WWW-Authenticate` value for a `401` answer: a Basic challenge naming the realm. */
export function portalChallenge(auth: PortalAuth): string {
  const configured = auth.realm ?? '';
  const realm = configured.trim() === '' ? DEFAULT_PORTAL_REALM : configured.replace(/["\\]/g, '');
  return `Basic realm="${realm}", charset="UTF-8"`;
}

/**
 * Refuse a listening address that would expose the portal without the gate.
 *
 * Loopback addresses are allowed without `auth` because that is the local portal's default;
 * anything else requires `auth`, and the error names the host so a misconfiguration is fixed at
 * the call site rather than discovered from the outside.
 */
export function assertPortalBinding(host: string, auth: PortalAuth | undefined): void {
  if (auth !== undefined) return;
  if (LOOPBACK_HOSTS.has(host)) return;
  throw new Error(
    `refusing to bind ${host} without portal auth: configure auth or bind a loopback address`,
  );
}
