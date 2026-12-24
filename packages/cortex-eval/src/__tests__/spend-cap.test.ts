import { describe, expect, it } from 'vitest';
import { SpendCap, SpendCapExceededError } from '../spend-cap.js';

const RATES = {
  cacheHitCnyPerMillion: 0.8,
  cacheMissCnyPerMillion: 4,
  outputCnyPerMillion: 16,
};

type Options = ConstructorParameters<typeof SpendCap>[0];
const OPTIONS: Options = { capCny: 10, rates: RATES, worstCompletionTokens: 1000 };

describe('SpendCap validation', () => {
  it('rejects a non-positive or non-finite cap', () => {
    for (const capCny of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new SpendCap({ ...OPTIONS, capCny })).toThrow(/capCny/);
    }
  });

  it('rejects negative or non-finite rates', () => {
    expect(
      () => new SpendCap({ ...OPTIONS, rates: { ...RATES, outputCnyPerMillion: -1 } }),
    ).toThrow(/outputCnyPerMillion/);
    expect(
      () => new SpendCap({ ...OPTIONS, rates: { ...RATES, cacheHitCnyPerMillion: Number.NaN } }),
    ).toThrow(/cacheHitCnyPerMillion/);
    expect(
      () =>
        new SpendCap({
          ...OPTIONS,
          rates: { ...RATES, cacheMissCnyPerMillion: Number.POSITIVE_INFINITY },
        }),
    ).toThrow(/cacheMissCnyPerMillion/);
  });

  it('rejects a non-positive or fractional worst completion', () => {
    for (const worstCompletionTokens of [0, -5, 1.5, Number.NaN]) {
      expect(() => new SpendCap({ ...OPTIONS, worstCompletionTokens })).toThrow(
        /worstCompletionTokens/,
      );
    }
  });

  it('rejects a reasoning factor below one', () => {
    for (const reasoningFactor of [0.5, Number.NaN, -1]) {
      expect(() => new SpendCap({ ...OPTIONS, reasoningFactor })).toThrow(/reasoningFactor/);
    }
  });

  it('defaults the reasoning factor to one', () => {
    const cap = new SpendCap(OPTIONS);
    expect(cap.capCny).toBe(10);
    expect(cap.spentCny).toBe(0);
  });
});

describe('SpendCap.reserve', () => {
  it('prices the prompt as cache-miss tokens and the completion at the worst case', () => {
    const cap = new SpendCap(OPTIONS);
    // 200 bytes / 2 = 100 prompt tokens; max(500, 1000) = 1000 completion tokens.
    const reserved = cap.reserve('x'.repeat(200), 500);
    expect(reserved).toBeCloseTo((100 * 4 + 1000 * 16) / 1_000_000, 12);
  });

  it('treats an omitted max_tokens as zero and still reserves the worst completion', () => {
    const cap = new SpendCap(OPTIONS);
    expect(cap.reserve('x'.repeat(200))).toBeCloseTo((100 * 4 + 1000 * 16) / 1_000_000, 12);
  });

  it('uses the declared max_tokens when it exceeds the configured worst case', () => {
    const cap = new SpendCap(OPTIONS);
    const reserved = cap.reserve('abc', 5000);
    expect(reserved).toBeCloseTo((2 * 4 + 5000 * 16) / 1_000_000, 12);
  });

  it('applies the reasoning factor to the completion reserve', () => {
    const cap = new SpendCap({ ...OPTIONS, reasoningFactor: 3 });
    const reserved = cap.reserve('abc', 1000);
    expect(reserved).toBeCloseTo((2 * 4 + 3000 * 16) / 1_000_000, 12);
  });

  it('refuses before a call would cross the cap, and names the three numbers', () => {
    const cap = new SpendCap({ ...OPTIONS, capCny: 0.02 });
    const reserved = cap.reserve('abc', 1000);
    expect(reserved).toBeCloseTo(0.016008, 9);
    cap.settle(
      { promptTokens: 0, completionTokens: 1000, cacheHitPromptTokens: 0, unpricedCalls: 0 },
      reserved,
    );
    let error: unknown;
    try {
      cap.reserve('abc', 1000);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SpendCapExceededError);
    expect((error as SpendCapExceededError).capCny).toBe(0.02);
    expect((error as SpendCapExceededError).spentCny).toBeCloseTo(0.016, 12);
    expect((error as SpendCapExceededError).name).toBe('SpendCapExceededError');
    expect((error as Error).message).toContain('no request was sent');
  });

  it('counts UTF-8 bytes rather than UTF-16 length for the prompt bound', () => {
    const cap = new SpendCap(OPTIONS);
    const ascii = cap.reserve('abc', 1000);
    const chinese = cap.reserve('中文字', 1000);
    expect(chinese).toBeGreaterThan(ascii);
  });
});

describe('SpendCap.settle', () => {
  it('replaces the reservation with the priced usage, separating cached and uncached input', () => {
    const cap = new SpendCap(OPTIONS);
    const reserved = cap.reserve('x'.repeat(200), 1000);
    cap.settle(
      { promptTokens: 1000, completionTokens: 500, cacheHitPromptTokens: 600, unpricedCalls: 0 },
      reserved,
    );
    const expected = (600 * 0.8 + 400 * 4 + 500 * 16) / 1_000_000;
    expect(cap.spentCny).toBeCloseTo(expected, 12);

    const implied = new SpendCap(OPTIONS);
    const impliedReserved = implied.reserve('x'.repeat(200), 1000);
    implied.settle(
      { promptTokens: 1000, completionTokens: 500, cacheHitPromptTokens: 600 },
      impliedReserved,
    );
    expect(implied.spentCny).toBeCloseTo(expected, 12);
  });

  it('keeps the reservation when the response carries no usage or an unpriced call', () => {
    const cap = new SpendCap(OPTIONS);
    const reserved = cap.reserve('abc', 1000);
    cap.settle(undefined, reserved);
    expect(cap.spentCny).toBeCloseTo(reserved, 12);

    const second = new SpendCap(OPTIONS);
    const secondReserved = second.reserve('abc', 1000);
    second.settle(
      { promptTokens: 0, completionTokens: 0, cacheHitPromptTokens: 0, unpricedCalls: 1 },
      secondReserved,
    );
    expect(second.spentCny).toBeCloseTo(secondReserved, 12);
  });

  it('clamps malformed negative and over-counted cache figures rather than crediting a bill', () => {
    const cap = new SpendCap(OPTIONS);
    cap.settle(
      {
        promptTokens: 100,
        completionTokens: -5,
        cacheHitPromptTokens: 500,
        unpricedCalls: 0,
      },
      0,
    );
    expect(cap.spentCny).toBeCloseTo((100 * 0.8) / 1_000_000, 12);
  });

  it('throws after an overrun so the next call cannot be sent', () => {
    const cap = new SpendCap({ ...OPTIONS, capCny: 0.02 });
    const reserved = cap.reserve('abc', 1000);
    expect(() =>
      cap.settle(
        { promptTokens: 100, completionTokens: 2000, cacheHitPromptTokens: 0, unpricedCalls: 0 },
        reserved,
      ),
    ).toThrow(SpendCapExceededError);
    expect(cap.spentCny).toBeGreaterThan(0.02);
    expect(() => cap.reserve('abc', 1000)).toThrow(SpendCapExceededError);
  });

  it('holds in-flight reservations against the cap until they settle', () => {
    const cap = new SpendCap({ ...OPTIONS, capCny: 0.02 });
    const first = cap.reserve('abc', 1000);
    expect(first).toBeCloseTo(0.016008, 9);
    let error: unknown;
    try {
      cap.reserve('abc', 1000);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SpendCapExceededError);
    expect((error as SpendCapExceededError).spentCny).toBe(0);
    // The in-flight reservation plus the one being asked for: both are committed against the cap.
    expect((error as SpendCapExceededError).reservedCny).toBeCloseTo(0.032016, 9);
    cap.settle(
      { promptTokens: 2, completionTokens: 100, cacheHitPromptTokens: 0, unpricedCalls: 0 },
      first,
    );
    expect(cap.reserve('abc', 1000)).toBeCloseTo(0.016008, 9);
  });
});
