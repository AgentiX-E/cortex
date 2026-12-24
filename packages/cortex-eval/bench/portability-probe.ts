/**
 * Run the 12-probe capability set against two readers with a hard spend cap, classify each reader,
 * replay the one-way guard over the observed signals, and write one evidence document.
 *
 *     pnpm --filter @agentix-e/cortex-eval probe:portability -- --out /tmp/portability.json
 *
 * The cap is enforced before every HTTP request by `SpendCap`; reaching it stops the run with the
 * evidence written so far and a non-zero exit rather than asking the provider for one more call.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import process from 'node:process';
import {
  CAPABILITY_PROBES,
  DegradationGuard,
  GUARD_PERSISTENCE,
  GUARD_TRIGGER,
  GUARD_WINDOW,
  PROBE_CASES,
  SpendCap,
  SpendCapExceededError,
  classifyPortability,
  controlledGuardReplay,
  verifyPortabilityEvidence,
  type DegradationSignal,
  type GuardReplay,
  type PortabilityEvidence,
  type ProbeOutcome,
  type ProbeReply,
  type ProbeTrial,
  type ProviderPortabilityEvidence,
  type SpendRates,
  type SpendUsage,
} from '@agentix-e/cortex-eval';

type ProviderConfig = {
  readonly id: string;
  readonly model: string;
  readonly url: string;
  readonly keyEnv: string;
  readonly rates: SpendRates;
};

/**
 * The two readers. DeepSeek rates are `tools/spend-projection.mjs`'s dated table (2026-11-09);
 * Zhipu's are `tools/prices/zhipu-glm-4-6.json` (2026-12-12). Both are declared worst-case rates:
 * the cap may stop a run early, which is the safe direction.
 */
const PROVIDERS: readonly ProviderConfig[] = [
  {
    id: 'deepseek',
    model: 'deepseek-chat',
    url: 'https://api.deepseek.com/chat/completions',
    keyEnv: 'DEEPSEEK_API_KEY',
    rates: { cacheHitCnyPerMillion: 0.2, cacheMissCnyPerMillion: 2, outputCnyPerMillion: 3 },
  },
  {
    id: 'zhipu',
    model: 'glm-4.6',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    keyEnv: 'ZHIPU_API_KEY',
    rates: { cacheHitCnyPerMillion: 0.8, cacheMissCnyPerMillion: 4, outputCnyPerMillion: 16 },
  },
];

type ChatResponse = {
  readonly reply: ProbeReply;
  readonly usage: SpendUsage | undefined;
};

type ChatUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One request, retried on 429 and 5xx with a bounded ladder. Every attempt reserves before it is sent
 * and settles after its response, so a retry is priced too.
 */
async function ask(
  provider: ProviderConfig,
  apiKey: string,
  prompt: string,
  maxTokens: number,
  timeoutMs: number,
  temperature: number | undefined,
  cap: SpendCap,
): Promise<ChatResponse> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const reserved = cap.reserve(prompt, maxTokens);
    const body: Record<string, unknown> = {
      model: provider.model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
      stream: false,
    };
    if (temperature !== undefined) body['temperature'] = temperature;
    const startedAt = performance.now();
    let response: Response;
    try {
      response = await fetch(provider.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if ((error as { name?: string }).name === 'TimeoutError') {
        cap.settle(undefined, reserved);
        return {
          reply: {
            text: '',
            finishReason: null,
            timedOut: true,
            elapsedMs: performance.now() - startedAt,
          },
          usage: undefined,
        };
      }
      cap.settle(undefined, reserved);
      lastError = error;
      await sleep(2000 * (attempt + 1));
      continue;
    }
    const bodyText = await response.text();
    const raw = bodyText.slice(0, 2000);
    if (response.status === 429 || response.status >= 500) {
      cap.settle(undefined, reserved);
      lastError = new Error(`HTTP ${response.status}: ${raw}`);
      const retryAfter = Number(response.headers.get('retry-after') ?? '');
      await sleep(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 30_000)
          : 2000 * (attempt + 1),
      );
      continue;
    }
    if (!response.ok) {
      cap.settle(undefined, reserved);
      throw new Error(`${provider.id} answered HTTP ${response.status}: ${raw}`);
    }
    let parsed: {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
      usage?: ChatUsage;
    };
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch (error) {
      cap.settle(undefined, reserved);
      throw new Error(`${provider.id} answered a non-JSON body: ${String(error)}`);
    }
    const usageBlock = parsed.usage;
    const usage: SpendUsage | undefined =
      usageBlock === undefined
        ? undefined
        : {
            promptTokens: usageBlock.prompt_tokens ?? 0,
            completionTokens: usageBlock.completion_tokens ?? 0,
            cacheHitPromptTokens:
              usageBlock.prompt_cache_hit_tokens ??
              usageBlock.prompt_tokens_details?.cached_tokens ??
              0,
            unpricedCalls: 0,
            calls: 1,
          };
    cap.settle(usage, reserved);
    const choice = parsed.choices?.[0];
    return {
      reply: {
        text: choice?.message?.content ?? '',
        finishReason: choice?.finish_reason ?? null,
        timedOut: false,
        elapsedMs: performance.now() - startedAt,
      },
      usage,
    };
  }
  throw new Error(`${provider.id} did not answer after four attempts: ${String(lastError)}`);
}

/** What the one-way guard sees for one call, derived from that call's real reply. */
function signalOf(
  probeId: string,
  reply: ProbeReply,
  singlePass: boolean,
): DegradationSignal | undefined {
  if (reply.timedOut) return 'deadline-exceeded';
  if (reply.text.trim() === '') return 'empty-completion';
  if (probeId.startsWith('abstain') && !singlePass) return 'abstention-unrecognised';
  if (probeId !== 'sample-repeat' && !singlePass) return 'parse-failed';
  return undefined;
}

async function runProvider(
  provider: ProviderConfig,
  repeats: number,
  cap: SpendCap,
): Promise<ProviderPortabilityEvidence> {
  const apiKey = process.env[provider.keyEnv];
  if (apiKey === undefined || apiKey === '') {
    throw new Error(`${provider.keyEnv} is not set`);
  }
  const startSpent = cap.spentCny;
  let calls = 0;
  const trials: ProbeTrial[] = [];
  const signals: DegradationSignal[] = [];

  for (const definition of CAPABILITY_PROBES) {
    const probe = PROBE_CASES.get(definition.id);
    if (probe === undefined) throw new Error(`no case for probe ${definition.id}`);
    const passes: boolean[] = [];
    for (let repetition = 0; repetition < repeats; repetition += 1) {
      const replies: ProbeReply[] = [];
      const callCount = probe.callsPerRepetition ?? 1;
      for (let call = 0; call < callCount; call += 1) {
        const response = await ask(
          provider,
          apiKey,
          probe.prompt,
          probe.maxTokens,
          probe.timeoutMs,
          probe.omitTemperature === true ? undefined : 0,
          cap,
        );
        calls += 1;
        replies.push(response.reply);
        const singlePass = callCount === 1 ? probe.judge([response.reply]) : true;
        const signal = signalOf(definition.id, response.reply, singlePass);
        if (signal !== undefined) signals.push(signal);
      }
      passes.push(probe.judge(replies));
    }
    const passed = passes.filter(Boolean).length > repeats / 2;
    trials.push({ id: definition.id, passed, repeats: passes });
  }

  const outcomes: ProbeOutcome[] = trials.map((trial) => ({
    id: trial.id,
    passed: trial.passed,
  }));
  const classification = classifyPortability(outcomes);
  if (classification.kind !== 'verified') {
    throw new Error(
      `${provider.id} classification is unverified: ${classification.missing.join(', ')}`,
    );
  }
  const guard = new DegradationGuard(classification.bucket);
  for (const signal of signals) guard.observe(signal);
  const guardReplay: GuardReplay = {
    initialBucket: classification.bucket,
    finalBucket: guard.bucket,
    downgrades: guard.downgrades.map((downgrade) => ({
      from: downgrade.from,
      to: downgrade.to,
      signal: downgrade.signal,
      observed: downgrade.observed,
      total: downgrade.total,
    })),
    observations: signals.length,
  };
  return {
    provider: provider.id,
    model: provider.model,
    budgetCny: cap.capCny,
    spentCny: cap.spentCny - startSpent,
    calls,
    probes: trials,
    classification,
    guardReplay,
  };
}

function argValue(argv: readonly string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const out = argValue(argv, '--out') ?? 'portability-probe.json';
  const budget = Number(
    argValue(argv, '--budget-cny') ?? process.env['CORTEX_SPEND_CAP_CNY'] ?? '20',
  );
  const repeats = Number(argValue(argv, '--repeats') ?? '5');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats % 2 === 0) {
    throw new Error(
      `--repeats must be a positive odd integer, received ${JSON.stringify(String(repeats))}`,
    );
  }
  const selected = argValue(argv, '--providers');
  const ids =
    selected === undefined ? PROVIDERS.map((provider) => provider.id) : selected.split(',');
  const providers = ids.map((id) => {
    const found = PROVIDERS.find((provider) => provider.id === id.trim());
    if (found === undefined) throw new Error(`unknown provider ${JSON.stringify(id)}`);
    return found;
  });
  if (providers.length === 0) throw new Error('no provider selected');

  const collected: ProviderPortabilityEvidence[] = [];
  const evidence: PortabilityEvidence = {
    repeats,
    providers: collected,
    controlledReplay: controlledGuardReplay(),
  };
  let remaining = budget;
  let failure: string | undefined;
  for (const provider of providers) {
    if (remaining <= 0) {
      failure = 'budget exhausted before the next provider';
      break;
    }
    const providerCap = new SpendCap({
      capCny: remaining,
      rates: provider.rates,
      worstCompletionTokens: 2048,
      reasoningFactor: 2,
    });
    let result: ProviderPortabilityEvidence;
    try {
      result = await runProvider(provider, repeats, providerCap);
    } catch (error) {
      if (error instanceof SpendCapExceededError) {
        failure = error.message;
        break;
      }
      throw error;
    }
    collected.push({ ...result, budgetCny: budget, spentCny: providerCap.spentCny });
    remaining = Math.max(0, remaining - providerCap.spentCny);
  }
  const verification = verifyPortabilityEvidence(evidence);
  const document = {
    generatedAt: new Date().toISOString(),
    budgetCny: budget,
    probeCount: CAPABILITY_PROBES.length,
    mustPassCount: CAPABILITY_PROBES.filter((probe) => probe.mustPass).length,
    providersCount: evidence.providers.length,
    guardWindow: GUARD_WINDOW,
    guardTrigger: GUARD_TRIGGER,
    guardPersistence: GUARD_PERSISTENCE,
    ...evidence,
    totalSpentCny: evidence.providers.reduce((sum, item) => sum + item.spentCny, 0),
    violations: verification.violations,
    issues: verification.issues,
    ...(failure === undefined ? {} : { abortedByBudget: failure }),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  for (const item of evidence.providers) {
    process.stdout.write(
      `${item.provider}/${item.model}: ${item.classification.kind === 'verified' ? item.classification.bucket : 'unverified'} ` +
        `spent ${item.spentCny.toFixed(4)} CNY, ${item.calls} calls, ` +
        `downgrades ${item.guardReplay.downgrades.length}, failures ` +
        `${
          item.probes
            .filter((trial) => !trial.passed)
            .map((trial) => trial.id)
            .join(',') || 'none'
        }\n`,
    );
  }
  process.stdout.write(
    `wrote ${out}: violations=${verification.violations}, totalSpent=${document.totalSpentCny.toFixed(4)} CNY` +
      `${failure === undefined ? '' : `, aborted: ${failure}`}\n`,
  );
  return failure !== undefined || verification.violations > 0 ? 1 : 0;
}

process.exitCode = await main();
