/**
 * The spend cap as the benchmark's LLM transport sees it: one environment-declared ceiling, one
 * process-wide meter, and a fetch wrapper that reserves before every attempt and settles after.
 *
 * ## Why this exists beside `SpendCap` rather than inside the adapter
 *
 * `OpenAICompatibleLLM` lives in `cortex-ai` and knows nothing about CNY prices; `SpendCap` lives
 * here because its rates are the benchmark's declaration. The adapter already takes a `fetchFn` for
 * testability (`createDeadlineFetch` is the production one), so the seam where a request leaves the
 * process is the place a ceiling can be enforced without teaching the provider client economics.
 *
 * ## Why the cap is process-wide
 *
 * A reader and a judge are built by two factory calls, and route-scoped readers by a third. A cap
 * constructed per call would be one ceiling per client rather than one per run -- the exact shape
 * `SpendCap`'s own docblock refuses. The registry is keyed by the ceiling and the reserve
 * parameters, while each call passes its provider's rates, so two providers share the money and
 * keep their own prices.
 *
 * ## Why it is off unless asked for
 *
 * Every archived arm ran without a cap, and a cap that appeared by default would change their
 * semantics (a run that always fit its cap is not a run whose transport was capped). An unset
 * `CORTEX_SPEND_CAP_CNY` returns the base fetch unchanged.
 */
import { SpendCap, type SpendRates, type SpendUsage } from './spend-cap.js';

const CAP_VARIABLE = 'CORTEX_SPEND_CAP_CNY';
const RATES_VARIABLE = 'CORTEX_SPEND_RATES';
const WORST_VARIABLE = 'CORTEX_SPEND_WORST_COMPLETION_TOKENS';
const FACTOR_VARIABLE = 'CORTEX_SPEND_REASONING_FACTOR';

/** Completion tokens reserved when a request names no `max_tokens` and the operator names none. */
const DEFAULT_WORST_COMPLETION_TOKENS = 8192;

/**
 * Published rates for the two shipped models, in CNY per million tokens.
 *
 * An unknown model is refused rather than priced at one of these: using `deepseek-chat`'s rate for
 * `deepseek-v4-pro` would turn a ceiling into an under-count, and a cap that under-counts is the
 * report `SpendCap` exists to replace. The operator names a rate through `CORTEX_SPEND_RATES`.
 */
const KNOWN_RATES: Readonly<Record<string, SpendRates>> = {
  'deepseek:deepseek-chat': {
    cacheHitCnyPerMillion: 0.2,
    cacheMissCnyPerMillion: 2,
    outputCnyPerMillion: 3,
  },
  'zhipu:glm-4.6': {
    cacheHitCnyPerMillion: 0.8,
    cacheMissCnyPerMillion: 4,
    outputCnyPerMillion: 16,
  },
};

type Env = Record<string, string | undefined>;

type CompletionUsageBody = {
  readonly usage?: {
    readonly prompt_tokens?: unknown;
    readonly completion_tokens?: unknown;
    readonly prompt_cache_hit_tokens?: unknown;
    readonly prompt_tokens_details?: { readonly cached_tokens?: unknown };
  };
};

function readCapCny(env: Env): number | undefined {
  const raw = (env[CAP_VARIABLE] ?? '').trim();
  if (raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `${CAP_VARIABLE} must be a positive finite number, received ${JSON.stringify(raw)}; ` +
        'leave it unset to run without a cap.',
    );
  }
  return value;
}

function readWorstCompletionTokens(env: Env): number {
  const raw = (env[WORST_VARIABLE] ?? '').trim();
  if (raw === '') return DEFAULT_WORST_COMPLETION_TOKENS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `${WORST_VARIABLE} must be a positive integer, received ${JSON.stringify(raw)}.`,
    );
  }
  return value;
}

function readReasoningFactor(env: Env): number {
  const raw = (env[FACTOR_VARIABLE] ?? '').trim();
  if (raw === '') return 1;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(
      `${FACTOR_VARIABLE} must be a finite number of at least 1, received ${JSON.stringify(raw)}.`,
    );
  }
  return value;
}

function parseRatesText(raw: string): SpendRates {
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.length !== 3) {
    throw new Error(
      `${RATES_VARIABLE} must be "cacheHit,cacheMiss,output" in CNY per million tokens, ` +
        `received ${JSON.stringify(raw)}.`,
    );
  }
  const values = parts.map((part) => Number(part));
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error(
      `${RATES_VARIABLE} must contain three non-negative finite numbers, received ${JSON.stringify(raw)}.`,
    );
  }
  return {
    cacheHitCnyPerMillion: values[0]!,
    cacheMissCnyPerMillion: values[1]!,
    outputCnyPerMillion: values[2]!,
  };
}

function resolveRates(env: Env, providerId: string, model: string): SpendRates {
  const override = (env[RATES_VARIABLE] ?? '').trim();
  if (override !== '') return parseRatesText(override);
  const known = KNOWN_RATES[`${providerId}:${model}`];
  if (known === undefined) {
    throw new Error(
      `${CAP_VARIABLE} is set for ${providerId}:${model}, which has no declared rate table; ` +
        `set ${RATES_VARIABLE}="cacheHit,cacheMiss,output" or leave the cap unset.`,
    );
  }
  return known;
}

const caps = new Map<string, SpendCap>();

function sharedCap(
  capCny: number,
  worstCompletionTokens: number,
  reasoningFactor: number,
  seedRates: SpendRates,
): SpendCap {
  const key = `${capCny}|${worstCompletionTokens}|${reasoningFactor}`;
  const existing = caps.get(key);
  if (existing !== undefined) return existing;
  const created = new SpendCap({
    capCny,
    rates: seedRates,
    worstCompletionTokens,
    reasoningFactor,
  });
  caps.set(key, created);
  return created;
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * The usage block a provider returned, or `undefined` when the body carries none.
 *
 * Same fields `parseUsage` reads one layer down, and `unpricedCalls: 0` means the call is priced:
 * a body with a usage block is settled from tokens, a body without one keeps its reserve.
 */
function readUsage(bodyText: string): SpendUsage | undefined {
  let parsed: CompletionUsageBody;
  try {
    parsed = JSON.parse(bodyText) as CompletionUsageBody;
  } catch {
    return undefined;
  }
  const block = parsed.usage;
  if (block === undefined) return undefined;
  return {
    promptTokens: numeric(block.prompt_tokens) ?? 0,
    completionTokens: numeric(block.completion_tokens) ?? 0,
    cacheHitPromptTokens:
      numeric(block.prompt_cache_hit_tokens) ??
      numeric(block.prompt_tokens_details?.cached_tokens) ??
      0,
    unpricedCalls: 0,
    calls: 1,
  };
}

function maxTokensFromBody(body: string): number | undefined {
  if (body === '') return undefined;
  try {
    const parsed = JSON.parse(body) as { readonly max_tokens?: unknown };
    const value = parsed.max_tokens;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Wrap a fetch so every attempt reserves its worst case before the request leaves and settles the
 * provider's reported usage afterwards. With no cap in the environment the base fetch is returned
 * untouched, which is the identity the archived arms saw.
 */
export function createSpendCappedFetch(
  fetchFn: typeof fetch,
  env: Env,
  providerId: string,
  model: string,
): typeof fetch {
  const capCny = readCapCny(env);
  if (capCny === undefined) return fetchFn;
  const rates = resolveRates(env, providerId, model);
  const cap = sharedCap(capCny, readWorstCompletionTokens(env), readReasoningFactor(env), rates);
  return async (input, init) => {
    // The whole JSON body is the prompt bound: it includes the model and framing bytes, which makes
    // the token estimate slightly high rather than low.
    const body = typeof init?.body === 'string' ? init.body : '';
    const reserved = cap.reserve(body, maxTokensFromBody(body), rates);
    let response: Response;
    try {
      response = await fetchFn(input, init);
    } catch (error) {
      cap.settle(undefined, reserved, rates);
      throw error;
    }
    // A body that cannot be read is an unpriced call, not an exception out of the wrapper: the
    // reserve stays booked, and the caller sees the error its own transport layer raises.
    let usage: SpendUsage | undefined;
    try {
      usage = readUsage(await response.clone().text());
    } catch {
      usage = undefined;
    }
    cap.settle(usage, reserved, rates);
    return response;
  };
}
