/**
 * Portal authentication: the Basic gate, the challenge, the binding rule and the gate in front of
 * a live server's pages and APIs.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_PORTAL_REALM,
  DEFAULT_PORTAL_SCOPES,
  assertPortalBinding,
  authenticatePortal,
  authorizePortal,
  hasPortalScope,
  portalChallenge,
} from '../node/auth.js';
import type { PortalAuth, PortalIdentity } from '../node/auth.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const AUTH: PortalAuth = {
  credentials: [
    { user: 'alice', password: 'open sesame' },
    { user: 'bob', password: 'other' },
  ],
};

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
}

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(auth?: PortalAuth): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-auth-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: 'auth-test-key',
    store: openQueueFile(join(root, 'queue.json')),
    ...(auth === undefined ? {} : { auth }),
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe('authorizePortal', () => {
  it('accepts each configured credential and compares the scheme case-insensitively', () => {
    expect(authorizePortal(AUTH, basic('alice', 'open sesame'))).toBe(true);
    expect(authorizePortal(AUTH, basic('bob', 'other'))).toBe(true);
    const lower = basic('alice', 'open sesame').replace('Basic', 'basic');
    expect(authorizePortal(AUTH, lower)).toBe(true);
    expect(authorizePortal(AUTH, `  ${basic('alice', 'open sesame')}  `)).toBe(true);
  });

  it('refuses a missing header, another scheme and malformed payloads', () => {
    expect(authorizePortal(AUTH, undefined)).toBe(false);
    expect(authorizePortal(AUTH, 'Bearer abc')).toBe(false);
    expect(authorizePortal(AUTH, 'Basic')).toBe(false);
    expect(authorizePortal(AUTH, 'Basic !!!')).toBe(false);
    expect(authorizePortal(AUTH, basic('alice', 'wrong'))).toBe(false);
    expect(authorizePortal(AUTH, basic('carol', 'open sesame'))).toBe(false);
    expect(authorizePortal(AUTH, `Basic ${Buffer.from('nocolon').toString('base64')}`)).toBe(false);
    expect(authorizePortal(AUTH, `Basic ${Buffer.from(':password').toString('base64')}`)).toBe(
      false,
    );
    expect(authorizePortal(AUTH, basic('alice', ''))).toBe(false);
  });

  it('refuses every header when no credential is configured', () => {
    expect(authorizePortal({ credentials: [] }, basic('alice', 'open sesame'))).toBe(false);
  });
});

describe('authenticatePortal', () => {
  it('resolves the user, tenant label and scopes of a matched credential', () => {
    const scoped: PortalAuth = {
      credentials: [
        { user: 'alice', password: 'open sesame' },
        { user: 'carol', password: 'pw', tenant: ' acme ', scopes: ['read'] },
        { user: 'dave', password: 'pw2', tenant: '   ', scopes: [] },
      ],
    };
    const alice = authenticatePortal(scoped, basic('alice', 'open sesame'));
    expect(alice).toEqual({ user: 'alice', tenant: 'alice', scopes: ['read', 'write', 'decide'] });
    expect(alice?.scopes).toBe(DEFAULT_PORTAL_SCOPES);
    expect(authenticatePortal(scoped, basic('carol', 'pw'))).toEqual({
      user: 'carol',
      tenant: 'acme',
      scopes: ['read'],
    });
    expect(authenticatePortal(scoped, basic('dave', 'pw2'))).toEqual({
      user: 'dave',
      tenant: 'dave',
      scopes: ['read', 'write', 'decide'],
    });
    expect(authenticatePortal(scoped, basic('carol', 'wrong'))).toBeUndefined();
    expect(authenticatePortal(scoped, undefined)).toBeUndefined();
  });

  it('answers scope membership from the identity', () => {
    const identity: PortalIdentity = { user: 'reader', tenant: 'reader', scopes: ['read'] };
    expect(hasPortalScope(identity, 'read')).toBe(true);
    expect(hasPortalScope(identity, 'write')).toBe(false);
    expect(hasPortalScope(identity, 'decide')).toBe(false);
    const reviewer: PortalIdentity = {
      user: 'reviewer',
      tenant: 'reviewer',
      scopes: ['read', 'decide'],
    };
    expect(hasPortalScope(reviewer, 'decide')).toBe(true);
    expect(hasPortalScope(reviewer, 'write')).toBe(false);
  });
});

describe('portalChallenge', () => {
  it('uses the default realm when none is given or it is blank', () => {
    expect(portalChallenge({ credentials: [] })).toBe(
      `Basic realm="${DEFAULT_PORTAL_REALM}", charset="UTF-8"`,
    );
    expect(portalChallenge({ realm: '   ', credentials: [] })).toBe(
      `Basic realm="${DEFAULT_PORTAL_REALM}", charset="UTF-8"`,
    );
  });

  it('names the configured realm and strips quote and backslash characters', () => {
    expect(portalChallenge({ realm: 'Cortex Portal', credentials: [] })).toBe(
      'Basic realm="Cortex Portal", charset="UTF-8"',
    );
    expect(portalChallenge({ realm: 'a"b\\c', credentials: [] })).toBe(
      'Basic realm="abc", charset="UTF-8"',
    );
  });
});

describe('assertPortalBinding', () => {
  it('allows loopback hosts without auth and refuses every other host by name', () => {
    expect(() => assertPortalBinding('127.0.0.1', undefined)).not.toThrow();
    expect(() => assertPortalBinding('::1', undefined)).not.toThrow();
    expect(() => assertPortalBinding('localhost', undefined)).not.toThrow();
    expect(() => assertPortalBinding('0.0.0.0', undefined)).toThrow(
      'refusing to bind 0.0.0.0 without portal auth: configure auth or bind a loopback address',
    );
    expect(() => assertPortalBinding('192.168.1.5', undefined)).toThrow(/without portal auth/);
  });

  it('allows any host when auth is configured', () => {
    expect(() => assertPortalBinding('0.0.0.0', AUTH)).not.toThrow();
  });
});

describe('the server gate', () => {
  it('answers 401 with a Basic challenge until a valid credential is presented', async () => {
    const server = await serve(AUTH);
    for (const route of ['/', '/studio', '/chunks', '/api/capabilities', '/api/formats']) {
      const response = await fetch(`${server.url}${route}`);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(
        'Basic realm="cortex-playground", charset="UTF-8"',
      );
      expect(await response.json()).toEqual({ error: 'authentication required' });
    }
    const wrong = await fetch(`${server.url}/`, {
      headers: { authorization: basic('alice', 'wrong') },
    });
    expect(wrong.status).toBe(401);

    const ok = await fetch(`${server.url}/chunks`, {
      headers: { authorization: basic('bob', 'other') },
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('<h1>Chunks</h1>');
  });

  it('gates the JSON API and lets an authenticated request through', async () => {
    const server = await serve(AUTH);
    const body = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';
    const refused = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body,
    });
    expect(refused.status).toBe(401);

    const accepted = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('alice', 'open sesame') },
      body,
    });
    expect(accepted.status).toBe(200);
    const payload = (await accepted.json()) as { reading: { ok: boolean; formatId: string } };
    expect(payload.reading.ok).toBe(true);
    expect(payload.reading.formatId).toBe('turtle');
  });

  it('admits a credential only to the methods its scopes name', async () => {
    const auth: PortalAuth = {
      credentials: [
        { user: 'reader', password: 'r', scopes: ['read'] },
        { user: 'writer', password: 'w', scopes: ['write'] },
      ],
    };
    const server = await serve(auth);
    const body = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';

    const readOk = await fetch(`${server.url}/chunks`, {
      headers: { authorization: basic('reader', 'r') },
    });
    expect(readOk.status).toBe(200);

    const head = await fetch(`${server.url}/chunks`, {
      method: 'HEAD',
      headers: { authorization: basic('reader', 'r') },
    });
    // HEAD needs only the read scope: the gate lets it through and no route answers it.
    expect(head.status).toBe(404);

    const writeRefused = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('reader', 'r') },
      body,
    });
    expect(writeRefused.status).toBe(403);
    expect(await writeRefused.json()).toEqual({ error: 'the credential lacks the "write" scope' });

    const readRefused = await fetch(`${server.url}/chunks`, {
      headers: { authorization: basic('writer', 'w') },
    });
    expect(readRefused.status).toBe(403);
    expect(await readRefused.json()).toEqual({ error: 'the credential lacks the "read" scope' });

    const writeOk = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('writer', 'w') },
      body,
    });
    expect(writeOk.status).toBe(200);
  });

  it('requires the decide scope on the decision routes and does not imply write from it', async () => {
    const auth: PortalAuth = {
      credentials: [
        { user: 'writer', password: 'w', scopes: ['read', 'write'] },
        { user: 'reviewer', password: 'r', scopes: ['read', 'decide'] },
      ],
    };
    const server = await serve(auth);
    const body = JSON.stringify({ decision: 'approve', actor: 'writer', reason: 'r' });
    for (const route of [
      '/api/approvals/x/decisions',
      '/proposals/x/decisions',
      '/api/proposals/x/decisions',
    ]) {
      const refused = await fetch(`${server.url}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: basic('writer', 'w') },
        body,
      });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'the credential lacks the "decide" scope' });
    }
    const review = await fetch(`${server.url}/api/approvals/x/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basic('reviewer', 'r') },
      body,
    });
    // The gate admits the reviewer (404: no approval has that id); decide does not imply write.
    expect(review.status).toBe(404);
    const writeRefused = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('reviewer', 'r') },
      body: '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n',
    });
    expect(writeRefused.status).toBe(403);
    expect(await writeRefused.json()).toEqual({ error: 'the credential lacks the "write" scope' });
  });

  it('marks readings with the credential tenant and defaults to the user name', async () => {
    const auth: PortalAuth = {
      credentials: [
        { user: 'alice', password: 'pw', tenant: 'acme' },
        { user: 'bob', password: 'pw2' },
      ],
    };
    const server = await serve(auth);
    const body = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';

    const acme = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('alice', 'pw') },
      body,
    });
    const acmePayload = (await acme.json()) as { reading: { tenant: string } };
    expect(acmePayload.reading.tenant).toBe('acme');

    const bob = await fetch(`${server.url}/api/chunks?name=a.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: basic('bob', 'pw2') },
      body,
    });
    const bobPayload = (await bob.json()) as { reading: { tenant: string } };
    expect(bobPayload.reading.tenant).toBe('bob');
  });

  it('leaves a loopback server open when no auth is configured and refuses a non-loopback bind', async () => {
    const server = await serve();
    const open = await fetch(`${server.url}/chunks`);
    expect(open.status).toBe(200);

    await expect(
      startPlaygroundServer({
        tiles: [tile()],
        approvalKey: 'auth-test-key',
        store: openQueueFile(join(tmpdir(), 'cortex-auth-refused-queue.json')),
        host: '0.0.0.0',
      }),
    ).rejects.toThrow(/refusing to bind 0\.0\.0\.0 without portal auth/);
  });
});
