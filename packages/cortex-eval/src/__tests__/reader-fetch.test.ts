import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { connectionTimeoutsFor, createDeadlineFetch } from '../reader-fetch.js';

/**
 * The connection bounds under a declared reader deadline.
 *
 * Run `50319607146` (`R2`) lost run 0 at question 121 of 121 on four consecutive
 * `TypeError: fetch failed` attempts, each ending at `~300.7 s` (`attemptsMs=[300857, 300760,
 * 300753, 300749]`) while the adapter's retry log printed `deadline=600000ms`. Node's fetch is
 * undici, whose `headersTimeout`/`bodyTimeout` default to 300 s, so the declared deadline was
 * unreachable: the transport's own cap fired first and reported as a network fault.
 */
describe('connectionTimeoutsFor', () => {
  it('puts both connection bounds strictly above the declared deadline', () => {
    const timeouts = connectionTimeoutsFor(600_000);
    expect(timeouts.headersTimeout).toBeGreaterThan(600_000);
    expect(timeouts.bodyTimeout).toBeGreaterThan(600_000);
    expect(timeouts.headersTimeout).toBe(timeouts.bodyTimeout);
  });

  it('keeps a fixed margin so the declared deadline is the bound that fires', () => {
    expect(connectionTimeoutsFor(600_000)).toEqual({
      headersTimeout: 630_000,
      bodyTimeout: 630_000,
    });
    expect(connectionTimeoutsFor(300_000)).toEqual({
      headersTimeout: 330_000,
      bodyTimeout: 330_000,
    });
  });
});

describe('createDeadlineFetch', () => {
  it('hands a dispatcher and every caller init field to the fetch it wraps', async () => {
    const calls: { input: unknown; init: Record<string, unknown> }[] = [];
    const base = async (input: unknown, init?: Record<string, unknown>): Promise<Response> => {
      calls.push({ input, init: init ?? {} });
      return new Response('ok');
    };
    const fetchFn = createDeadlineFetch(600_000, base as never);
    const controller = new AbortController();
    const response = await fetchFn('http://example.invalid/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    expect(await response.text()).toBe('ok');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toBe('http://example.invalid/v1/chat/completions');
    expect(calls[0]!.init['method']).toBe('POST');
    expect(calls[0]!.init['body']).toBe('{}');
    expect(calls[0]!.init['signal']).toBe(controller.signal);
    const dispatcher = calls[0]!.init['dispatcher'] as { dispatch?: unknown };
    expect(typeof dispatcher.dispatch).toBe('function');
  });

  it('works without an init object', async () => {
    const calls: { init?: Record<string, unknown> | undefined }[] = [];
    const base = async (_input: unknown, init?: Record<string, unknown>): Promise<Response> => {
      calls.push({ init });
      return new Response('ok');
    };
    const fetchFn = createDeadlineFetch(60_000, base as never);
    await fetchFn('http://example.invalid/x');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init).toBeDefined();
    expect(calls[0]!.init!['method']).toBeUndefined();
    expect(calls[0]!.init!['signal']).toBeUndefined();
    expect(calls[0]!.init!['dispatcher']).toBeDefined();
  });

  it('propagates a rejection from the fetch it wraps unchanged', async () => {
    const failure = new TypeError('fetch failed');
    const base = async (): Promise<Response> => {
      throw failure;
    };
    const fetchFn = createDeadlineFetch(60_000, base as never);
    await expect(fetchFn('http://example.invalid/x')).rejects.toBe(failure);
  });

  it('reaches a local server through the real undici fetch and returns the body', async () => {
    const server = createServer((_request, response) => {
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('answered');
      }, 50);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('expected a TCP address');
      }
      const fetchFn = createDeadlineFetch(60_000);
      const response = await fetchFn(`http://127.0.0.1:${address.port}/x`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('answered');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
