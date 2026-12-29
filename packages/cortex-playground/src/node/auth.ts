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
 * A presented `user:password` is compared against each configured credential by SHA-256 digest
 * with `timingSafeEqual`, so the comparison leaks neither the password length nor where two
 * strings first differ, and every credential is compared before the decision is taken. The
 * password is compared as a whole; a user that matches with the wrong password is a refusal, not a
 * different answer, so the gate does not tell a caller which half was wrong.
 *
 * ## Why the binding rule exists
 *
 * Authentication is optional so the loopback development portal keeps working without setup. That
 * default would become a vulnerability the moment a host bound the server to another interface, so
 * `startPlaygroundServer` refuses a non-loopback host without `auth`: the gate is configuration,
 * but leaving it off on a reachable address is not a decision this server is willing to take for
 * the caller.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

/** One credential the gate accepts. */
export type PortalCredential = {
  readonly user: string;
  readonly password: string;
};

/** What the gate needs: the credentials and, optionally, the realm the browser shows in its prompt. */
export type PortalAuth = {
  readonly realm?: string;
  readonly credentials: readonly PortalCredential[];
};

/** The realm named when `auth.realm` is absent. */
export const DEFAULT_PORTAL_REALM = 'cortex-playground';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

function digest(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/**
 * Decide whether one `Authorization` header satisfies the gate.
 *
 * The header must be `Basic` with a base64 `user:password` pair (the scheme is compared
 * case-insensitively, as RFC 7617 requires); a missing header, another scheme, a malformed or
 * non-decodable payload, an empty user or an empty password is a refusal.
 */
export function authorizePortal(auth: PortalAuth, header: string | undefined): boolean {
  if (header === undefined) return false;
  const match = /^Basic[ \t]+([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
  if (match === null) return false;
  const decoded = Buffer.from(match[1] as string, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon <= 0) return false;
  const user = decoded.slice(0, colon);
  const password = decoded.slice(colon + 1);
  if (password === '') return false;
  const presented = digest(`${user}:${password}`);
  let accepted = false;
  for (const credential of auth.credentials) {
    const expected = digest(`${credential.user}:${credential.password}`);
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) {
      accepted = true;
    }
  }
  return accepted;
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
