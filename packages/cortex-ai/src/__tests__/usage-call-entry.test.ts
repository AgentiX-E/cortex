/**
 * The per-call usage entry: who made the call, whether it was priced, and what it bought.
 *
 * ## Why the aggregate alone was not enough
 *
 * `snapshot()` answers "how much did the run spend" and cannot answer "which model, and was this
 * call priced". A consumer that is not `cortex-eval` has no `AsyncLocalStorage` scope and no way
 * to re-derive a call's entry without keeping a second copy of the provider's response. These
 * tests pin the one hop that hands it the entry, the frozen shape of the entry itself, and the
 * fact that forwarding it into a tally changes no aggregate number.
 */
import { describe, expect, it } from 'vitest';

import { OpenAICompatibleLLM, createUsageTally, observeUsage } from '../index.js';
import { recordUsage } from '../usage.js';

function answering(status: number, body: string): typeof fetch {
  return (async () => new Response(body, { status })) as unknown as typeof fetch;
}

function build(fetchFn: typeof fetch): OpenAICompatibleLLM {
  return new OpenAICompatibleLLM({
    baseUrl: 'https://provider.invalid/v1',
    apiKey: 'test-key-not-a-secret',
    model: 'deepseek-chat',
    fetchFn,
  });
}

const PRICED_BODY =
  '{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":3}}';

describe('the per-call entry', () => {
  it('reaches the observer with the configured model, priced flag and both token counts', async () => {
    const seen: unknown[] = [];
    const restore = observeUsage((usage, truncated, call) => {
      seen.push({ promptTokens: usage?.promptTokens ?? null, truncated, call });
    });
    try {
      await build(answering(200, PRICED_BODY)).complete('prompt');
    } finally {
      restore();
    }

    expect(seen).toEqual([
      {
        promptTokens: 11,
        truncated: false,
        call: {
          model: 'deepseek-chat',
          priced: true,
          promptTokens: 11,
          completionTokens: 3,
          truncated: false,
        },
      },
    ]);
  });

  it('marks an unpriced call as priced:false and omits the token fields rather than zeroing them', async () => {
    const calls: unknown[] = [];
    const restore = observeUsage((_usage, _truncated, call) => calls.push(call));
    try {
      await build(answering(200, 'null')).complete('prompt');
    } finally {
      restore();
    }

    expect(calls).toEqual([{ model: 'deepseek-chat', priced: false, truncated: false }]);
    expect(calls[0]).toBeTruthy();
    expect('promptTokens' in (calls[0] as object)).toBe(false);
    expect('completionTokens' in (calls[0] as object)).toBe(false);
  });

  it('carries the truncation flag onto the entry of a reply cut off at the output limit', async () => {
    const calls: unknown[] = [];
    const restore = observeUsage((_usage, _truncated, call) => calls.push(call));
    try {
      await build(
        answering(
          200,
          '{"choices":[{"message":{"content":"partial"},"finish_reason":"length"}],"usage":{"prompt_tokens":4,"completion_tokens":2}}',
        ),
      ).complete('prompt');
    } finally {
      restore();
    }

    expect(calls).toEqual([
      {
        model: 'deepseek-chat',
        priced: true,
        promptTokens: 4,
        completionTokens: 2,
        truncated: true,
      },
    ]);
  });

  it('forwards into a tally without moving the aggregate, and keeps entries in call order', async () => {
    const tally = createUsageTally();
    const restore = observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
    try {
      const llm = build(answering(200, PRICED_BODY));
      await llm.complete('one');
      await build(answering(200, 'null')).complete('two');
    } finally {
      restore();
    }

    const snapshot = tally.snapshot();
    expect(snapshot.calls).toBe(2);
    expect(snapshot.unpricedCalls).toBe(1);
    expect(snapshot.promptTokens).toBe(11);
    expect(snapshot.completionTokens).toBe(3);

    const entries = tally.entries();
    expect(entries).toEqual([
      {
        model: 'deepseek-chat',
        priced: true,
        promptTokens: 11,
        completionTokens: 3,
        truncated: false,
      },
      { model: 'deepseek-chat', priced: false, truncated: false },
    ]);
  });

  it('returns a copy of the entry list, so a consumer cannot edit a booked entry', () => {
    const tally = createUsageTally();
    tally.record(undefined, false, {
      model: 'm',
      priced: false,
      truncated: false,
    });
    const entries = tally.entries() as unknown as { model: string }[];
    entries.push({ model: 'injected' });
    entries[0] = { model: 'edited' };

    expect(tally.entries()).toEqual([{ model: 'm', priced: false, truncated: false }]);
  });

  it('leaves the third argument absent for a recorder that was given no model', () => {
    let seen: unknown = 'sentinel';
    const restore = observeUsage((_usage, _truncated, call) => {
      seen = call;
    });
    try {
      recordUsage(undefined);
    } finally {
      restore();
    }

    expect(seen).toBeUndefined();
  });
});
