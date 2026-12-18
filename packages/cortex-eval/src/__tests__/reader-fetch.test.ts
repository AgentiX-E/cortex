import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createDeadlineFetch } from '../reader-fetch.js';

describe('createDeadlineFetch', () => {
  it('hands a dispatcher and every caller init field to the fetch it wraps', async () => {
    const calls: { input: unknown; init: Record<string, unknown> }[] = [];
    const base = async (input: unknown, init?: Record<string, unknown>): Promise<Response> => {
      calls.push({ input, init: init ?? {} });
      return new Response('ok');
    };
    const fetchFn = createDeadlineFetch(630_000, base as never);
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
    const fetchFn = createDeadlineFetch(90_000, base as never);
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
    const fetchFn = createDeadlineFetch(90_000, base as never);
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
      const fetchFn = createDeadlineFetch(90_000);
      const response = await fetchFn(`http://127.0.0.1:${address.port}/x`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('answered');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
