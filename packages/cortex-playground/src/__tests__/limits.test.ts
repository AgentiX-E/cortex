/**
 * The per-caller fixed-window rate limiter: its configuration checks, window arithmetic and the
 * 429 answer the server produces once a caller spends its budget.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createRateLimiter } from '../node/index.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { PortalAuth, RateLimiter } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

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

describe('createRateLimiter', () => {
  it('refuses a non-positive or non-integer request count and a non-positive window', () => {
    expect(() => createRateLimiter({ requests: 0, windowMs: 1000 })).toThrow(
      'portal limits need a positive integer request count',
    );
    expect(() => createRateLimiter({ requests: 1.5, windowMs: 1000 })).toThrow(
      'portal limits need a positive integer request count',
    );
    expect(() => createRateLimiter({ requests: 1, windowMs: 0 })).toThrow(
      'portal limits need a positive window in milliseconds',
    );
    expect(() => createRateLimiter({ requests: 1, windowMs: Number.POSITIVE_INFINITY })).toThrow(
      'portal limits need a positive window in milliseconds',
    );
  });

  it('admits a budget, refuses past it with a whole-second retry, and reopens a fresh window', () => {
    let at = 1_000;
    const limiter = createRateLimiter({ requests: 2, windowMs: 10_000 }, () => at);

    expect(limiter('alice')).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 });
    expect(limiter('alice')).toEqual({ allowed: true, remaining: 0, retryAfterSeconds: 0 });
    at = 4_200;
    expect(limiter('alice')).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 7 });

    expect(limiter('bob')).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 });

    at = 11_000;
    expect(limiter('alice')).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 });
  });

  it('uses the wall clock when no clock is injected', () => {
    const limiter = createRateLimiter({ requests: 1, windowMs: 60_000 });
    expect(limiter('alice').allowed).toBe(true);
    expect(limiter('alice').allowed).toBe(false);
  });
});

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(
  options: {
    readonly auth?: PortalAuth;
    readonly limits?: { readonly requests: number; readonly windowMs: number };
    readonly limiter?: RateLimiter;
  } = {},
): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-limits-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: 'limits-test-key',
    store: openQueueFile(join(root, 'queue.json')),
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.limiter === undefined ? {} : { limiter: options.limiter }),
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe('the server rate limit', () => {
  it('answers 429 with Retry-After once the anonymous budget is spent', async () => {
    const server = await serve({ limits: { requests: 2, windowMs: 60_000 } });
    expect((await fetch(`${server.url}/api/capabilities`)).status).toBe(200);
    expect((await fetch(`${server.url}/api/capabilities`)).status).toBe(200);

    const refused = await fetch(`${server.url}/api/capabilities`);
    expect(refused.status).toBe(429);
    const retryAfter = Number(refused.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(await refused.json()).toEqual({ error: 'rate limit exceeded' });
  });

  it('keys the budget by authenticated user when a gate is configured', async () => {
    const auth: PortalAuth = {
      credentials: [
        { user: 'alice', password: 'a' },
        { user: 'bob', password: 'b' },
      ],
    };
    const server = await serve({ auth, limits: { requests: 1, windowMs: 60_000 } });
    const header = (user: string, password: string): string =>
      `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;

    const first = await fetch(`${server.url}/api/capabilities`, {
      headers: { authorization: header('alice', 'a') },
    });
    expect(first.status).toBe(200);
    const second = await fetch(`${server.url}/api/capabilities`, {
      headers: { authorization: header('alice', 'a') },
    });
    expect(second.status).toBe(429);

    const other = await fetch(`${server.url}/api/capabilities`, {
      headers: { authorization: header('bob', 'b') },
    });
    expect(other.status).toBe(200);
  });

  it('lets a host-injected limiter replace the per-process budget', async () => {
    const seen: string[] = [];
    const server = await serve({
      limits: { requests: 100, windowMs: 60_000 },
      limiter: (key) => {
        seen.push(key);
        return { allowed: false, remaining: 0, retryAfterSeconds: 3 };
      },
    });
    const refused = await fetch(`${server.url}/api/capabilities`);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('3');
    expect(await refused.json()).toEqual({ error: 'rate limit exceeded' });
    expect(seen).toEqual(['anonymous']);
  });
});
