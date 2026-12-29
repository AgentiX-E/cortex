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
  assertPortalBinding,
  authorizePortal,
  portalChallenge,
} from '../node/auth.js';
import type { PortalAuth } from '../node/auth.js';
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
