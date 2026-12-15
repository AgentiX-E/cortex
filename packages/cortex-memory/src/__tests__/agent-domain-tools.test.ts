/**
 * The shipped tool surface and the agent runtime, in one process.
 *
 * `cortex-ai` cannot import `cortex-memory`, and the surface's types only have to be structurally
 * compatible with what the runtime asks for. That makes the join point invisible to both package
 * suites: a rename on one side would still compile in isolation and fail only in a consumer. This
 * case is the consumer — it builds the surface through the published entry, drives it with the
 * runtime through its published subpath, and asserts that the prompt carries one domain and that
 * a neighbour's tool is refused by the surface's own rule.
 */
import { describe, expect, it } from 'vitest';

import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';
import { createToolSurface } from '@agentix-e/cortex-memory';
import { runDomainTools } from '@agentix-e/cortex-ai/agent';

function scriptedLlm(replies: readonly string[]): LLM & { readonly prompts: string[] } {
  const prompts: string[] = [];
  const queue = [...replies];
  return {
    prompts,
    complete: (prompt: string, _opts?: CompleteOptions) => {
      prompts.push(prompt);
      const next = queue.shift();
      if (next === undefined) return Promise.reject(new Error('script exhausted'));
      return Promise.resolve(next);
    },
    completeStructured: <T>(_prompt: string, _schema: JsonSchema): Promise<T> =>
      Promise.reject(new Error('the tool runtime decides with one complete() call')),
  };
}

describe('the published tool surface drives the domain runtime', () => {
  it('renders only the selected domain and executes a validated call', async () => {
    const reading = createToolSurface({
      domains: [
        {
          id: 'research',
          description: 'read-only retrieval',
          tools: [
            {
              name: 'search',
              parameters: [{ name: 'query', type: 'string', required: true }],
            },
          ],
        },
        {
          id: 'billing',
          description: 'money movement',
          tools: [
            {
              name: 'refund',
              parameters: [{ name: 'order', type: 'string', required: true }],
            },
          ],
        },
      ],
    });
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    const llm = scriptedLlm([
      '{"action":"call","tool":"refund","arguments":{"order":"o1"}}',
      '{"action":"call","tool":"search","arguments":{"query":"beach"}}',
      '{"action":"done"}',
    ]);
    const executed: string[] = [];
    const trace = await runDomainTools({
      domain: 'research',
      task: 'find the beach note',
      surface: reading.surface,
      llm,
      execute: ({ tool, arguments: args }) => {
        executed.push(`${tool}:${String(args['query'])}`);
        return 'one hit';
      },
    });

    expect(trace.stop).toBe('done');
    expect(executed).toEqual(['search:beach']);
    expect(trace.steps[0]?.outcome).toMatchObject({ kind: 'refused', reason: 'unlisted-tool' });
    expect(trace.steps[1]?.outcome).toEqual({ kind: 'result', observation: 'one hit' });
    expect(llm.prompts[0]).toContain('search(query: string)');
    expect(llm.prompts[0]).not.toContain('refund(order: string)');
    expect(llm.prompts[1]).toContain('"billing"');
  });

  it('refuses a surface whose domain is not published before calling the model', async () => {
    const reading = createToolSurface({
      domains: [
        {
          id: 'ops',
          description: 'health',
          tools: [{ name: 'ping', parameters: [] }],
        },
      ],
    });
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    const llm = scriptedLlm([]);
    const trace = await runDomainTools({
      domain: 'billing',
      task: 'refund',
      surface: reading.surface,
      llm,
      execute: () => 'never',
    });
    expect(trace.stop).toBe('unknown-domain');
    expect(trace.calls).toBe(0);
    expect(llm.prompts).toEqual([]);
  });
});
