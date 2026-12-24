import { describe, expect, it } from 'vitest';
import { createJudgeFromEnv, createLlmFromEnv } from '../llm-factory.js';
import { createSpendCappedFetch } from '../spend-guard.js';
import { SpendCapExceededError } from '../spend-cap.js';

const BASE_ENV = {
  CORTEX_SPEND_WORST_COMPLETION_TOKENS: '1000',
  CORTEX_SPEND_RATES: '0.2,2,3',
};

function completion(usage?: Record<string, unknown>, text = 'ok'): Response {
  const body: Record<string, unknown> = {
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
  };
  if (usage !== undefined) body['usage'] = usage;
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function requestInit(body: Record<string, unknown>): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) };
}

describe('createSpendCappedFetch environment contract', () => {
  it('is the identity when the cap is unset or blank', () => {
    const base = (async () => completion()) as typeof fetch;
    expect(createSpendCappedFetch(base, {}, 'deepseek', 'deepseek-chat')).toBe(base);
    expect(
      createSpendCappedFetch(base, { CORTEX_SPEND_CAP_CNY: '  ' }, 'deepseek', 'deepseek-chat'),
    ).toBe(base);
  });

  it('refuses a cap that is not a positive finite number', () => {
    const base = (async () => completion()) as typeof fetch;
    for (const raw of ['0', '-1', 'abc', 'Infinity']) {
      expect(() =>
        createSpendCappedFetch(base, { CORTEX_SPEND_CAP_CNY: raw }, 'deepseek', 'deepseek-chat'),
      ).toThrow(/CORTEX_SPEND_CAP_CNY/);
    }
  });

  it('refuses malformed worst-completion and reasoning-factor values', () => {
    const base = (async () => completion()) as typeof fetch;
    for (const raw of ['0', '-2', '1.5', 'abc']) {
      expect(() =>
        createSpendCappedFetch(
          base,
          { CORTEX_SPEND_CAP_CNY: '1', CORTEX_SPEND_WORST_COMPLETION_TOKENS: raw },
          'deepseek',
          'deepseek-chat',
        ),
      ).toThrow(/CORTEX_SPEND_WORST_COMPLETION_TOKENS/);
    }
    for (const raw of ['0.5', '0', 'abc', 'Infinity']) {
      expect(() =>
        createSpendCappedFetch(
          base,
          { CORTEX_SPEND_CAP_CNY: '1', CORTEX_SPEND_REASONING_FACTOR: raw },
          'deepseek',
          'deepseek-chat',
        ),
      ).toThrow(/CORTEX_SPEND_REASONING_FACTOR/);
    }
  });

  it('parses an explicit rate triple and refuses malformed ones', () => {
    const base = (async () => completion()) as typeof fetch;
    for (const raw of ['1,2', '1,2,3,4', '1,abc,3', '1,-2,3']) {
      expect(() =>
        createSpendCappedFetch(
          base,
          { CORTEX_SPEND_CAP_CNY: '1', CORTEX_SPEND_RATES: raw },
          'deepseek',
          'deepseek-chat',
        ),
      ).toThrow(/CORTEX_SPEND_RATES/);
    }
    expect(
      typeof createSpendCappedFetch(
        base,
        { CORTEX_SPEND_CAP_CNY: '1', CORTEX_SPEND_RATES: '1, 2, 3' },
        'deepseek',
        'deepseek-chat',
      ),
    ).toBe('function');
  });

  it('refuses an unpriced model unless the operator declares rates', () => {
    const base = (async () => completion()) as typeof fetch;
    expect(() =>
      createSpendCappedFetch(base, { CORTEX_SPEND_CAP_CNY: '1' }, 'deepseek', 'deepseek-v4-pro'),
    ).toThrow(/no declared rate table/);
    expect(
      typeof createSpendCappedFetch(
        base,
        { CORTEX_SPEND_CAP_CNY: '1', CORTEX_SPEND_RATES: '0.2,2,3' },
        'deepseek',
        'deepseek-v4-pro',
      ),
    ).toBe('function');
  });
});

describe('createSpendCappedFetch reserve and settle', () => {
  it('reserves before sending and refuses the request when the ceiling would be crossed', async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      return completion();
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.001' },
      'deepseek',
      'deepseek-chat',
    );
    await expect(
      wrapped('http://provider.invalid', requestInit({ max_tokens: 1000 })),
    ).rejects.toBeInstanceOf(SpendCapExceededError);
    expect(calls).toBe(0);
  });

  it('settles the provider usage so a priced call does not hold its worst-case reserve', async () => {
    const base = (async () =>
      completion({
        prompt_tokens: 100,
        completion_tokens: 10,
        prompt_cache_hit_tokens: 20,
      })) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.0041' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await expect(wrapped('http://provider.invalid', init)).resolves.toBeInstanceOf(Response);
    await expect(wrapped('http://provider.invalid', init)).resolves.toBeInstanceOf(Response);
  });

  it('keeps the reserve when the response carries no usage block', async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      return completion();
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.0042' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await wrapped('http://provider.invalid', init);
    await expect(wrapped('http://provider.invalid', init)).rejects.toBeInstanceOf(
      SpendCapExceededError,
    );
    expect(calls).toBe(1);
  });

  it('keeps the reserve when the response body is not JSON', async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      return new Response('not json', { status: 200 });
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.0043' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await wrapped('http://provider.invalid', init);
    await expect(wrapped('http://provider.invalid', init)).rejects.toBeInstanceOf(
      SpendCapExceededError,
    );
    expect(calls).toBe(1);
  });

  it('keeps the reserve and rethrows when the transport throws', async () => {
    let calls = 0;
    const failure = new Error('socket closed');
    const base = (async () => {
      calls += 1;
      throw failure;
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.0044' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await expect(wrapped('http://provider.invalid', init)).rejects.toBe(failure);
    await expect(wrapped('http://provider.invalid', init)).rejects.toBeInstanceOf(
      SpendCapExceededError,
    );
    expect(calls).toBe(1);
  });

  it('prices max_tokens above the configured worst case and handles absent bodies', async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      return completion();
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.01' },
      'deepseek',
      'deepseek-chat',
    );
    await expect(
      wrapped('http://provider.invalid', requestInit({ messages: [], max_tokens: 5000 })),
    ).rejects.toBeInstanceOf(SpendCapExceededError);
    expect(calls).toBe(0);

    const loose = createSpendCappedFetch(
      base,
      {
        ...BASE_ENV,
        CORTEX_SPEND_CAP_CNY: '1',
        CORTEX_SPEND_REASONING_FACTOR: '2',
      },
      'deepseek',
      'deepseek-chat',
    );
    await loose('http://provider.invalid');
    await loose('http://provider.invalid', { method: 'POST', body: 'not json' });
    await loose('http://provider.invalid', requestInit({ messages: [] }));
    await loose('http://provider.invalid', requestInit({ max_tokens: 'many' }));
    await loose('http://provider.invalid', requestInit({ max_tokens: 1.5 }));
    await loose('http://provider.invalid', requestInit({ max_tokens: 0 }));
    expect(calls).toBe(6);
  });

  it('reads cached tokens from either provider field and tolerates non-numeric fields', async () => {
    let calls = 0;
    const bodies: Response[] = [
      completion({
        prompt_tokens: 100,
        completion_tokens: 10,
        prompt_tokens_details: { cached_tokens: 50 },
      }),
      completion({ prompt_tokens: 'x', completion_tokens: null }),
    ];
    const base = (async () => {
      const next = bodies[calls];
      calls += 1;
      return next ?? completion();
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '1' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await wrapped('http://provider.invalid', init);
    await wrapped('http://provider.invalid', init);
    expect(calls).toBe(2);
  });

  it('releases the reservation when the response body cannot be read', async () => {
    let calls = 0;
    const base = (async () => {
      calls += 1;
      return {
        clone: () => ({
          text: async () => {
            throw new Error('stream aborted');
          },
        }),
      } as unknown as Response;
    }) as typeof fetch;
    const wrapped = createSpendCappedFetch(
      base,
      { ...BASE_ENV, CORTEX_SPEND_CAP_CNY: '0.007' },
      'deepseek',
      'deepseek-chat',
    );
    const init = requestInit({ messages: [], max_tokens: 1000 });
    await wrapped('http://provider.invalid', init);
    await wrapped('http://provider.invalid', init);
    await expect(wrapped('http://provider.invalid', init)).rejects.toBeInstanceOf(
      SpendCapExceededError,
    );
    expect(calls).toBe(2);
  });
});

describe('the factories install the cap on the real benchmark path', () => {
  it('stops a reader call before any request when the ceiling is already below one reserve', async () => {
    const reader = createLlmFromEnv({
      DEEPSEEK_API_KEY: 'test-key',
      DEEPSEEK_MODEL: 'deepseek-chat',
      CORTEX_SPEND_CAP_CNY: '0.001',
      CORTEX_SPEND_WORST_COMPLETION_TOKENS: '1000',
    });
    await expect(reader.complete('hello')).rejects.toBeInstanceOf(SpendCapExceededError);
  });

  it('stops a judge call before any request for the same reason', async () => {
    const judge = createJudgeFromEnv({
      DEEPSEEK_API_KEY: 'test-key',
      CORTEX_JUDGE_MODEL: 'deepseek-chat',
      CORTEX_SPEND_CAP_CNY: '0.002',
      CORTEX_SPEND_WORST_COMPLETION_TOKENS: '1000',
    });
    await expect(judge.complete('yes or no')).rejects.toBeInstanceOf(SpendCapExceededError);
  });
});
