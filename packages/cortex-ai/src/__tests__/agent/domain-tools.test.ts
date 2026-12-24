/**
 * The domain tool runtime: only the tools one published domain enumerates reach the model, and a
 * call that names a neighbour's tool is refused before any executor sees it.
 *
 * The failure this file is written against is the one `renderToolList` exists to prevent: a prompt
 * that lists one domain's tools while resolution answers from the union. Every negative case below
 * names the neighbour domain that holds the tool, so a regression that widens the surface shows up
 * as a different refusal message and not as a slightly different score.
 */
import { describe, expect, it } from 'vitest';

import {
  declareToolRegistry,
  renderToolList,
  resolveToolCall,
  toolsOf,
  type ToolCall,
  type ToolDomain,
  type ToolListing,
} from '@agentix-e/cortex-core/ontology';

import { runDomainTools } from '../../agent/domain-tools.js';
import { parseToolDecision } from '../../agent/tool-decision.js';
import type { ToolTrace } from '../../agent/tool-types.js';
import { ScriptedLlm } from './fixtures.js';

const domains: readonly ToolDomain[] = [
  {
    id: 'research',
    description: 'read-only retrieval',
    tools: [
      {
        name: 'search',
        parameters: [
          { name: 'query', type: 'string', required: true },
          { name: 'limit', type: 'number' },
          { name: 'verbose', type: 'boolean' },
          { name: 'tags', type: 'array' },
        ],
      },
      { name: 'lookup', parameters: [{ name: 'id', type: 'string', required: true }] },
      { name: 'inspect', parameters: [{ name: 'spec', type: 'object' }] },
    ],
  },
  {
    id: 'billing',
    description: 'money movement',
    tools: [
      {
        name: 'refund',
        parameters: [
          { name: 'order', type: 'string', required: true },
          { name: 'amount', type: 'number' },
        ],
      },
    ],
  },
  {
    id: 'ops',
    description: 'health checks',
    tools: [{ name: 'ping', parameters: [] }],
  },
];

type Surface = {
  list(domain: string): ToolListing;
  resolve(domain: string, tool: string): ToolCall;
  render(domain: string): string;
};

function surface(): Surface {
  const reading = declareToolRegistry(domains);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  const registry = reading.registry;
  return {
    list: (domain: string) => toolsOf(registry, domain),
    resolve: (domain: string, tool: string) => resolveToolCall(registry, domain, tool),
    render: (domain: string) => renderToolList(toolsOf(registry, domain)),
  };
}

type Executed = {
  readonly domain: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
};

function recordingExecutor(answer: string | Promise<string> = 'ok') {
  const executed: Executed[] = [];
  const execute = (call: Executed) => {
    executed.push(call);
    return answer;
  };
  return { executed, execute };
}

describe('parseToolDecision', () => {
  it('reads call and done, and accepts the wrapping a model adds', () => {
    expect(parseToolDecision('{"action":"done"}')).toEqual({ action: 'done' });
    expect(
      parseToolDecision('{"action":"call","tool":" search ","arguments":{"query":"x"}}'),
    ).toEqual({ action: 'call', tool: 'search', arguments: { query: 'x' } });
    expect(parseToolDecision('```json\n{"action":"call","tool":"ping"}\n```')).toEqual({
      action: 'call',
      tool: 'ping',
      arguments: {},
    });
    expect(parseToolDecision('{"action":"call","tool":"lookup","arguments":{"id":"a",},}')).toEqual(
      {
        action: 'call',
        tool: 'lookup',
        arguments: { id: 'a' },
      },
    );
    expect(parseToolDecision('{“action”:“done”}')).toEqual({ action: 'done' });
  });

  it('reports contract failures as unparsed rather than guessing', () => {
    expect(parseToolDecision('I will call search.')).toEqual({
      action: 'unparsed',
      reason: 'not-json',
    });
    expect(parseToolDecision('{"action":"call","tool":"search"')).toEqual({
      action: 'unparsed',
      reason: 'not-json',
    });
    expect(parseToolDecision('{"action":"run"}')).toEqual({
      action: 'unparsed',
      reason: 'unknown-action:run',
    });
    expect(parseToolDecision('{"action":"call","tool":"  "}')).toEqual({
      action: 'unparsed',
      reason: 'call-without-tool',
    });
    expect(parseToolDecision('{"action":"call","tool":7}')).toEqual({
      action: 'unparsed',
      reason: 'call-without-tool',
    });
    expect(parseToolDecision('{"action":"call","tool":"search","arguments":[1]}')).toEqual({
      action: 'unparsed',
      reason: 'invalid-arguments',
    });
    expect(parseToolDecision('{"action":"call","tool":"search","arguments":"x"}')).toEqual({
      action: 'unparsed',
      reason: 'invalid-arguments',
    });
    expect(parseToolDecision('{"action":"call","tool":"search","arguments":null}')).toEqual({
      action: 'unparsed',
      reason: 'invalid-arguments',
    });
    expect(parseToolDecision('{"action":}')).toEqual({ action: 'unparsed', reason: 'not-json' });
  });

  it('keeps the last recognised decision when a reasoning model echoes examples first', () => {
    expect(
      parseToolDecision(
        '{"action":"done"} {"action":"call","tool":"lookup","arguments":{"id":"a1"}}',
      ),
    ).toEqual({ action: 'call', tool: 'lookup', arguments: { id: 'a1' } });
    expect(
      parseToolDecision(
        '{"action":"call","tool":"lookup","arguments":{"id":"a1"}} {"action":"done"}',
      ),
    ).toEqual({ action: 'done' });
  });
});

describe('runDomainTools', () => {
  it('shows one rendered domain and feeds the observation into the next prompt', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"beach trip"}}',
      '{"action":"done"}',
    ]);
    const calls = recordingExecutor('found two turns');
    const trace = await runDomainTools({
      domain: 'research',
      task: 'find the beach trip',
      surface: surface(),
      llm,
      execute: calls.execute,
    });

    expect(trace.stop).toBe('done');
    expect(trace.domain).toBe('research');
    expect(trace.calls).toBe(2);
    expect(trace.observations).toEqual(['found two turns']);
    expect(trace.steps).toHaveLength(2);
    expect(trace.steps[0]).toMatchObject({
      step: 0,
      action: 'call',
      tool: 'search',
      arguments: { query: 'beach trip' },
      outcome: { kind: 'result', observation: 'found two turns' },
    });
    expect(trace.steps[0]?.promptChars).toBeGreaterThan(0);
    expect(trace.steps[1]).toMatchObject({
      step: 1,
      action: 'done',
      tool: null,
      arguments: null,
      outcome: { kind: 'none' },
    });
    expect(trace.promptChars).toBe(
      (trace.steps[0]?.promptChars ?? 0) + (trace.steps[1]?.promptChars ?? 0),
    );
    expect(calls.executed).toEqual([
      { domain: 'research', tool: 'search', arguments: { query: 'beach trip' } },
    ]);

    expect(llm.prompts[0]).toContain('find the beach trip');
    expect(llm.prompts[0]).toContain(
      'search(query: string, limit?: number, verbose?: boolean, tags?: array)',
    );
    expect(llm.prompts[0]).toContain('lookup(id: string)');
    expect(llm.prompts[0]).not.toContain('refund(');
    expect(llm.prompts[0]).toContain('OBSERVATIONS: none yet.');
    expect(llm.prompts[0]).toContain('You may take 4 more action(s), this one included.');
    expect(llm.prompts[1]).toContain('OBSERVATIONS:\n[1] found two turns');
    expect(llm.prompts[1]).toContain('You may take 3 more action(s), this one included.');
    expect(llm.options[0]?.temperature).toBe(0);
    expect(llm.options[0]?.maxTokens).toBe(512);
    expect(llm.options[0]?.schema?.properties?.['action']).toBeDefined();
  });

  it('refuses a neighbour domain tool without executing it, and tells the model where it lives', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"refund","arguments":{"order":"o1"}}',
      '{"action":"done"}',
    ]);
    const calls = recordingExecutor();
    const trace = await runDomainTools({
      domain: 'research',
      task: 'answer a question',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(calls.executed).toEqual([]);
    expect(trace.stop).toBe('done');
    expect(trace.steps[0]?.outcome).toMatchObject({
      kind: 'refused',
      reason: 'unlisted-tool',
    });
    const outcome = trace.steps[0]?.outcome;
    if (outcome?.kind === 'refused') expect(outcome.detail).toContain('"billing"');
    expect(trace.observations[0]).toContain('refused:');
    expect(trace.observations[0]).toContain('billing');
    expect(llm.prompts[1]).toContain('billing');
  });

  it('refuses a tool no domain publishes and reports it as unlisted', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"delete_everything","arguments":{}}',
      '{"action":"done"}',
    ]);
    const calls = recordingExecutor();
    const trace = await runDomainTools({
      domain: 'research',
      task: 'clean up',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(calls.executed).toEqual([]);
    const outcome = trace.steps[0]?.outcome;
    expect(outcome?.kind).toBe('refused');
    if (outcome?.kind === 'refused') {
      expect(outcome.detail).toContain('no published domain enumerates it');
    }
  });

  it('refuses arguments that do not match the tool schema without calling the executor', async () => {
    const cases: { readonly reply: string; readonly contains: string }[] = [
      {
        reply: '{"action":"call","tool":"search","arguments":{}}',
        contains: 'missing required argument "query" for search',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":"x","done":true}}',
        contains: 'argument "done" is not declared by search',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":7}}',
        contains: 'argument "query" of search expects string',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":"x","limit":"ten"}}',
        contains: 'argument "limit" of search expects number',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":"x","verbose":1}}',
        contains: 'argument "verbose" of search expects boolean',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":"x","tags":"one"}}',
        contains: 'argument "tags" of search expects array',
      },
      {
        reply: '{"action":"call","tool":"search","arguments":{"query":"x","limit":"5"}}',
        contains: 'expects number',
      },
    ];
    for (const one of cases) {
      const llm = new ScriptedLlm([one.reply, '{"action":"done"}']);
      const calls = recordingExecutor();
      const trace = await runDomainTools({
        domain: 'research',
        task: 'search',
        surface: surface(),
        llm,
        execute: calls.execute,
      });
      expect(calls.executed).toEqual([]);
      const outcome = trace.steps[0]?.outcome;
      expect(outcome).toMatchObject({ kind: 'refused', reason: 'invalid-arguments' });
      if (outcome?.kind === 'refused') expect(outcome.detail).toContain(one.contains);
      expect(trace.observations[0]).toContain(one.contains);
    }
  });

  it('accepts declared optional parameters of every documented shape and an empty argument list', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"x","limit":5,"verbose":true,"tags":["a"],"unused":1}}',
    ]);
    const calls = recordingExecutor();
    const first = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: calls.execute,
      maxSteps: 1,
    });
    expect(first.stop).toBe('step-limit');
    // `unused` is refused, so nothing reached the executor.
    expect(calls.executed).toEqual([]);

    const valid = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"x","limit":5,"verbose":true,"tags":["a"]}}',
      '{"action":"call","tool":"inspect","arguments":{"spec":{"a":1}}}',
      '{"action":"done"}',
    ]);
    const okCalls = recordingExecutor();
    const second = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm: valid,
      execute: okCalls.execute,
    });
    expect(second.stop).toBe('done');
    expect(okCalls.executed).toHaveLength(2);
    expect(okCalls.executed[1]?.arguments).toEqual({ spec: { a: 1 } });

    const noArgs = new ScriptedLlm(['{"action":"call","tool":"ping"}', '{"action":"done"}']);
    const pingCalls = recordingExecutor('pong');
    const third = await runDomainTools({
      domain: 'ops',
      task: 'check health',
      surface: surface(),
      llm: noArgs,
      execute: pingCalls.execute,
    });
    expect(third.stop).toBe('done');
    expect(pingCalls.executed).toEqual([{ domain: 'ops', tool: 'ping', arguments: {} }]);
  });

  it('reports non-object arguments as unparsed and stops', async () => {
    const llm = new ScriptedLlm(['{"action":"call","tool":"search","arguments":[1]}']);
    const calls = recordingExecutor();
    const trace = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(calls.executed).toEqual([]);
    expect(trace.stop).toBe('unparsed');
    expect(trace.steps[0]?.action).toBe('unparsed');
    expect(trace.steps[0]?.outcome).toEqual({
      kind: 'unparsed',
      reason: 'invalid-arguments',
    });
  });

  it('turns a provider error into llm-error without losing the trace', async () => {
    const llm = new ScriptedLlm([new Error('provider down')]);
    const calls = recordingExecutor();
    const trace = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(trace.stop).toBe('llm-error');
    expect(trace.calls).toBe(1);
    expect(trace.steps[0]?.action).toBe('unparsed');
    expect(trace.steps[0]?.outcome).toEqual({
      kind: 'unparsed',
      reason: 'llm: provider down',
    });
  });

  it('handles a non-Error rejection the same way', async () => {
    const llm = {
      complete: () => Promise.reject('stream closed'),
      completeStructured: () => Promise.reject(new Error('unused')),
    };
    const calls = recordingExecutor();
    const trace = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(trace.stop).toBe('llm-error');
    expect(trace.steps[0]?.outcome).toMatchObject({
      kind: 'unparsed',
      reason: 'llm: stream closed',
    });
  });

  it('stops at maxSteps and allows maxSteps 0 as the no-call control', async () => {
    const zeroLlm = new ScriptedLlm([]);
    const zeroCalls = recordingExecutor();
    const zero = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm: zeroLlm,
      execute: zeroCalls.execute,
      maxSteps: 0,
    });
    expect(zero.stop).toBe('step-limit');
    expect(zero.calls).toBe(0);
    expect(zero.promptChars).toBe(0);
    expect(zero.steps).toEqual([]);
    expect(zero.observations).toEqual([]);
    expect(zeroLlm.prompts).toEqual([]);

    const llm = new ScriptedLlm(['{"action":"call","tool":"ping","arguments":{}}']);
    const calls = recordingExecutor('pong');
    const one = await runDomainTools({
      domain: 'ops',
      task: 'check health',
      surface: surface(),
      llm,
      execute: calls.execute,
      maxSteps: 1,
    });
    expect(one.stop).toBe('step-limit');
    expect(one.calls).toBe(1);
    expect(calls.executed).toHaveLength(1);
  });

  it('requires positive budgets and a non-negative step budget', async () => {
    const llm = new ScriptedLlm([]);
    const calls = recordingExecutor();
    const base = {
      domain: 'research',
      task: 'x',
      surface: surface(),
      llm,
      execute: calls.execute,
    };
    await expect(runDomainTools({ ...base, maxSteps: -1 })).rejects.toThrow(
      'ToolRunOptions.maxSteps must be a non-negative integer, got -1.',
    );
    await expect(runDomainTools({ ...base, maxSteps: 1.5 })).rejects.toThrow(
      'ToolRunOptions.maxSteps must be a non-negative integer, got 1.5.',
    );
    await expect(runDomainTools({ ...base, maxTokens: 0 })).rejects.toThrow(
      'ToolRunOptions.maxTokens must be a positive integer, got 0.',
    );
    await expect(runDomainTools({ ...base, observationChars: 0 })).rejects.toThrow(
      'ToolRunOptions.observationChars must be a positive integer, got 0.',
    );
    await expect(runDomainTools({ ...base, budgetChars: 0 })).rejects.toThrow(
      'ToolRunOptions.budgetChars must be a positive integer, got 0.',
    );
  });

  it('truncates a long observation, sends custom maxTokens, and stops on the prompt budget', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"x"}}',
      '{"action":"done"}',
    ]);
    const calls = recordingExecutor('  abcdefgh\nij  ');
    const truncated = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: calls.execute,
      observationChars: 5,
      maxTokens: 64,
      budgetChars: 10_000,
    });
    expect(truncated.stop).toBe('done');
    expect(truncated.observations).toEqual(['abcde…']);
    expect(llm.prompts[1]).toContain('[1] abcde…');
    expect(llm.options[0]?.maxTokens).toBe(64);

    const budgetLlm = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"x"}}',
    ]);
    const budgetCalls = recordingExecutor('result');
    const budget = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm: budgetLlm,
      execute: budgetCalls.execute,
      budgetChars: 1,
    });
    expect(budget.stop).toBe('budget');
    expect(budget.calls).toBe(1);
    expect(budgetCalls.executed).toHaveLength(1);
    expect(budgetLlm.prompts).toHaveLength(1);
  });

  it('records an executor failure as an observation the model can react to', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"search","arguments":{"query":"x"}}',
      '{"action":"done"}',
    ]);
    let calls = 0;
    const trace = await runDomainTools({
      domain: 'research',
      task: 'search',
      surface: surface(),
      llm,
      execute: () => {
        calls += 1;
        throw new Error('disk full');
      },
    });
    expect(calls).toBe(1);
    expect(trace.stop).toBe('done');
    expect(trace.steps[0]?.outcome).toEqual({
      kind: 'error',
      detail: 'tool failed: disk full',
    });
    expect(trace.observations).toEqual(['error: tool failed: disk full']);
    expect(llm.prompts[1]).toContain('error: tool failed: disk full');
  });

  it('records a non-Error executor throw the same way', async () => {
    const llm = new ScriptedLlm(['{"action":"call","tool":"ping"}', '{"action":"done"}']);
    const trace = await runDomainTools({
      domain: 'ops',
      task: 'check health',
      surface: surface(),
      llm,
      execute: () => Promise.reject('boom'),
    });
    expect(trace.steps[0]?.outcome).toEqual({ kind: 'error', detail: 'tool failed: boom' });
  });
  it('awaits an asynchronous executor and reports an unknown domain before any call', async () => {
    const llm = new ScriptedLlm([
      '{"action":"call","tool":"ping","arguments":{}}',
      '{"action":"done"}',
    ]);
    const calls = recordingExecutor(Promise.resolve('async pong'));
    const asyncTrace: ToolTrace = await runDomainTools({
      domain: 'ops',
      task: 'check health',
      surface: surface(),
      llm,
      execute: calls.execute,
    });
    expect(asyncTrace.stop).toBe('done');
    expect(asyncTrace.observations).toEqual(['async pong']);

    const untouched = new ScriptedLlm([]);
    const unknownCalls = recordingExecutor();
    const unknown = await runDomainTools({
      domain: 'admin',
      task: 'check health',
      surface: surface(),
      llm: untouched,
      execute: unknownCalls.execute,
    });
    expect(unknown).toEqual({
      domain: 'admin',
      steps: [],
      calls: 0,
      promptChars: 0,
      observations: [],
      stop: 'unknown-domain',
    });
    expect(untouched.prompts).toEqual([]);
    expect(unknownCalls.executed).toEqual([]);
  });
});

describe('runDomainTools asset discovery', () => {
  const discovered = () => ({ ...surface(), domains: ['research', 'billing', 'ops'] });

  it('adds no directory block and no bytes when directoryChars is absent', async () => {
    const plain = new ScriptedLlm(['{"action":"done"}']);
    const baseline = await runDomainTools({
      domain: 'research',
      task: 'find one thing',
      surface: surface(),
      llm: plain,
      execute: () => 'unused',
    });
    const stripped = new ScriptedLlm(['{"action":"done"}']);
    const explicit = await runDomainTools({
      domain: 'research',
      task: 'find one thing',
      surface: discovered(),
      llm: stripped,
      execute: () => 'unused',
    });
    expect(plain.prompts[0]).not.toContain('PUBLISHED DOMAINS:');
    expect(stripped.prompts[0]).toBe(plain.prompts[0]);
    expect(explicit.promptChars).toBe(baseline.promptChars);
  });

  it('prepends the sorted directory and charges it to the prompt count', async () => {
    const plain = new ScriptedLlm(['{"action":"done"}']);
    const baseline = await runDomainTools({
      domain: 'research',
      task: 'find one thing',
      surface: surface(),
      llm: plain,
      execute: () => 'unused',
    });
    const llm = new ScriptedLlm(['{"action":"done"}']);
    const trace = await runDomainTools({
      domain: 'research',
      task: 'find one thing',
      directoryChars: 300,
      surface: discovered(),
      llm,
      execute: () => 'unused',
    });
    const prompt = llm.prompts[0] ?? '';
    expect(prompt).toContain('PUBLISHED DOMAINS:');
    expect(prompt).toContain('billing: money movement [tools: refund]');
    expect(prompt).toContain('ops: health checks [tools: ping]');
    expect(prompt).toContain('research: read-only retrieval [tools: inspect, lookup, search]');
    expect(prompt.indexOf('PUBLISHED DOMAINS:')).toBeLessThan(prompt.indexOf('TASK:'));
    // Discovery changes the prompt, not which domain's tools the runtime prints or resolves.
    expect(prompt).not.toContain('refund(');
    expect(trace.promptChars - baseline.promptChars).toBe(
      prompt.length - (plain.prompts[0]?.length ?? 0),
    );
    expect(trace.stop).toBe('done');
  });

  it('counts the directory against budgetChars', async () => {
    const step = '{"action":"call","tool":"search","arguments":{"query":"q"}}';
    const measured = await runDomainTools({
      domain: 'research',
      task: 'two steps',
      maxSteps: 5,
      surface: surface(),
      llm: new ScriptedLlm([step, '{"action":"done"}']),
      execute: () => 'unused',
    });
    expect(measured.stop).toBe('done');
    expect(measured.calls).toBe(2);

    const baseChars = measured.steps[0]?.promptChars ?? 0;
    const budgetChars = baseChars + 10;
    const withoutDirectory = await runDomainTools({
      domain: 'research',
      task: 'two steps',
      maxSteps: 5,
      budgetChars,
      surface: surface(),
      llm: new ScriptedLlm([step, '{"action":"done"}']),
      execute: () => 'unused',
    });
    expect(withoutDirectory.stop).toBe('done');

    const withDirectory = await runDomainTools({
      domain: 'research',
      task: 'two steps',
      maxSteps: 5,
      budgetChars,
      directoryChars: 300,
      surface: discovered(),
      llm: new ScriptedLlm([step, '{"action":"done"}']),
      execute: () => 'unused',
    });
    expect(withDirectory.stop).toBe('budget');
    expect(withDirectory.calls).toBe(1);
  });

  it('refuses discovery options that would make the directory untruthful', async () => {
    await expect(
      runDomainTools({
        domain: 'research',
        task: 'x',
        directoryChars: 0,
        surface: discovered(),
        llm: new ScriptedLlm([]),
        execute: () => 'unused',
      }),
    ).rejects.toThrow(/directoryChars must be a positive integer/);
    await expect(
      runDomainTools({
        domain: 'research',
        task: 'x',
        directoryChars: 100,
        surface: surface(),
        llm: new ScriptedLlm([]),
        execute: () => 'unused',
      }),
    ).rejects.toThrow(/directoryChars requires surface\.domains/);
  });

  it('still refuses an unknown domain with zero calls when a directory is requested', async () => {
    const llm = new ScriptedLlm([]);
    const trace = await runDomainTools({
      domain: 'admin',
      task: 'x',
      directoryChars: 100,
      surface: discovered(),
      llm,
      execute: () => 'unused',
    });
    expect(trace.stop).toBe('unknown-domain');
    expect(trace.calls).toBe(0);
    expect(trace.promptChars).toBe(0);
    expect(llm.prompts).toEqual([]);
  });
});
