/**
 * The L2 model producer: prompt assembly, provenance, ceilings and refusals.
 *
 * Every test drives `createModelSessionSummarizer` with an injected fake `LLM`, so the producer is
 * measured without a provider call; the composition with the lazy memo and the trace is exercised
 * through the public entry exactly as a host would write it.
 */
import { describe, expect, it } from 'vitest';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';
import type { IsolationContext } from '@agentix-e/cortex-core/isolation';
import {
  createLazySessionSummaries,
  createLayerTrace,
  createModelSessionSummarizer,
  LayerFailure,
} from '../index.js';

const ISOLATION: IsolationContext = {
  userId: 'u1',
  agentId: 'a1',
  sessionId: 's1',
};

const TURNS = [
  { id: 't1', content: 'I moved to Lisbon in May 2023.' },
  { id: 't2', content: 'The rent is 900 euro a month.' },
];

type Recorded = { prompt: string; opts: CompleteOptions | undefined };

function fakeLlm(reply: string | (() => Promise<string>)): { llm: LLM; calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    llm: {
      complete: async (prompt, opts) => {
        calls.push({ prompt, opts });
        return typeof reply === 'function' ? await reply() : reply;
      },
      completeStructured: async <T>(_prompt: string, _schema: JsonSchema): Promise<T> => {
        throw new Error('the summary producer never asks for structured output');
      },
    },
  };
}

function request(turns = TURNS) {
  return { sessionId: 's1', turns, isolation: ISOLATION };
}

const signalOf = () => new AbortController().signal;

describe('createModelSessionSummarizer', () => {
  it('builds one bounded prompt, calls the injected LLM and returns a model record', async () => {
    const { llm, calls } = fakeLlm('Moved to Lisbon in May 2023. Rent is 900 euro a month.');
    const producer = createModelSessionSummarizer({ llm, model: 'deepseek-chat', chars: 1200 });
    const summary = await producer.summarize(request(), signalOf());

    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('Session transcript:\n- I moved to Lisbon in May 2023.');
    expect(calls[0]!.prompt).toContain('- The rent is 900 euro a month.');
    expect(calls[0]!.opts).toMatchObject({ temperature: 0, maxTokens: 240 });
    expect(summary).toMatchObject({
      layer: 'l2',
      key: 's1',
      text: 'Moved to Lisbon in May 2023. Rent is 900 euro a month.',
      sourceTurnIds: ['t1', 't2'],
      promptVersion: 'llm-summary-v1:deepseek-chat',
      producer: 'model',
      isolation: ISOLATION,
    });
    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.sourceTurnIds)).toBe(true);
    expect(summary.promptDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(producer.promptVersion).toBe('llm-summary-v1:deepseek-chat');
    expect(producer.promptDigest).toBe(summary.promptDigest);
    expect(producer.model).toBe('deepseek-chat');
  });

  it('normalises whitespace, clips turns with an ellipsis and clips a long summary to the ceiling', async () => {
    const { llm, calls } = fakeLlm(`  ${'word '.repeat(40)}  `);
    const producer = createModelSessionSummarizer({
      llm,
      model: 'm',
      chars: 25,
      turnChars: 20,
      transcriptChars: 200,
    });
    const summary = await producer.summarize(
      request([
        { id: 't1', content: '  one\n\n two   three  ' },
        { id: 't2', content: 'a very long sentence that must be clipped' },
      ]),
      signalOf(),
    );
    expect(calls[0]!.prompt).toContain('- one two three');
    expect(calls[0]!.prompt).toContain('- a very long sentence…');
    expect(summary.text).toBe('word word word word word');
    expect(summary.text.length).toBeLessThanOrEqual(25);
  });

  it('drops the turns a transcript that is full could not carry and keeps their ids out of provenance', async () => {
    const { llm, calls } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({
      llm,
      model: 'm',
      chars: 100,
      transcriptChars: 60,
    });
    const summary = await producer.summarize(
      request([
        { id: 't1', content: 'Short first turn.' },
        { id: 't2', content: 'This second turn is far too long to fit in the remaining room.' },
      ]),
      signalOf(),
    );
    expect(calls[0]!.prompt).toContain('- Short first turn.');
    expect(calls[0]!.prompt).not.toContain('This second turn');
    expect(summary.sourceTurnIds).toEqual(['t1']);
  });

  it('clips the first turn when not even one line fits the transcript ceiling', async () => {
    const { llm, calls } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({
      llm,
      model: 'm',
      chars: 100,
      transcriptChars: 6,
    });
    const summary = await producer.summarize(
      request([{ id: 't1', content: 'This turn is much longer than six characters.' }]),
      signalOf(),
    );
    expect(calls[0]!.prompt).toContain('- This');
    expect(summary.sourceTurnIds).toEqual(['t1']);
  });

  it('skips blank turns and keeps each accepted turn id once', async () => {
    const { llm } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    const summary = await producer.summarize(
      request([
        { id: 't1', content: '   ' },
        { id: 't2', content: 'kept' },
        { id: 't2', content: 'kept again' },
      ]),
      signalOf(),
    );
    expect(summary.sourceTurnIds).toEqual(['t2']);
  });

  it('refuses a session with no turns or no non-blank turn', async () => {
    const { llm, calls } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    await expect(producer.summarize(request([]), signalOf())).rejects.toMatchObject({
      kind: 'refused',
      retryable: false,
      detail: /at least one turn/,
    });
    await expect(
      producer.summarize(request([{ id: 't1', content: '  ' }]), signalOf()),
    ).rejects.toMatchObject({ kind: 'refused', detail: /non-blank turn/ });
    expect(calls).toHaveLength(0);
  });

  it('refuses a blank or non-string reply', async () => {
    const blank = createModelSessionSummarizer({
      llm: fakeLlm('   ').llm,
      model: 'm',
      chars: 100,
    });
    await expect(blank.summarize(request(), signalOf())).rejects.toMatchObject({
      kind: 'refused',
      detail: /empty summary/,
    });
    const nonString = createModelSessionSummarizer({
      llm: fakeLlm(undefined as unknown as string).llm,
      model: 'm',
      chars: 100,
    });
    await expect(nonString.summarize(request(), signalOf())).rejects.toMatchObject({
      kind: 'refused',
      detail: /empty summary/,
    });
  });

  it('forwards the signal and refuses to start when it is already aborted', async () => {
    const { llm, calls } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    const aborted = new AbortController();
    aborted.abort(new Error('deadline'));
    await expect(producer.summarize(request(), aborted.signal)).rejects.toMatchObject({
      kind: 'timeout',
      retryable: true,
      detail: /before it started/,
    });
    expect(calls).toHaveLength(0);

    const controller = new AbortController();
    const live = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    await live.summarize(request(), controller.signal);
    expect(calls[0]!.opts?.signal).toBe(controller.signal);
  });

  it('maps an aborted call, a late reply, a provider error, a spend cap and a layer failure', async () => {
    const controller = new AbortController();
    const aborting = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        controller.abort(new Error('deadline'));
        throw new Error('socket closed');
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(aborting.summarize(request(), controller.signal)).rejects.toMatchObject({
      kind: 'timeout',
      detail: /cancelled/,
    });

    const lateController = new AbortController();
    const late = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        lateController.abort();
        return 'too late';
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(late.summarize(request(), lateController.signal)).rejects.toMatchObject({
      kind: 'timeout',
    });

    const provider = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        throw new Error('provider exploded');
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(provider.summarize(request(), signalOf())).rejects.toMatchObject({
      kind: 'provider',
      retryable: true,
      detail: 'provider exploded',
    });

    const nonError = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        throw 'plain string';
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(nonError.summarize(request(), signalOf())).rejects.toMatchObject({
      kind: 'provider',
      detail: 'plain string',
    });

    const capped = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        const error = new Error('budget reached');
        error.name = 'SpendCapExceededError';
        throw error;
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(capped.summarize(request(), signalOf())).rejects.toMatchObject({
      kind: 'budget',
      retryable: false,
      detail: 'budget reached',
    });

    const already = new LayerFailure({
      kind: 'refused',
      layer: 'l2',
      retryable: false,
      detail: 'kept as it was',
    });
    const passthrough = createModelSessionSummarizer({
      llm: fakeLlm(async () => {
        throw already;
      }).llm,
      model: 'm',
      chars: 100,
    });
    await expect(passthrough.summarize(request(), signalOf())).rejects.toBe(already);
  });

  it('validates every option at construction', () => {
    const { llm } = fakeLlm('x');
    expect(() => createModelSessionSummarizer({ llm, model: ' ', chars: 10 })).toThrow(/model/);
    expect(() => createModelSessionSummarizer({ llm, model: 'm', chars: 0 })).toThrow(/chars/);
    expect(() => createModelSessionSummarizer({ llm, model: 'm', chars: 1.5 })).toThrow(/chars/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, transcriptChars: 0 }),
    ).toThrow(/transcriptChars/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, turnChars: -1 }),
    ).toThrow(/turnChars/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, maxCompletionTokens: 2.5 }),
    ).toThrow(/maxCompletionTokens/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, temperature: 3 }),
    ).toThrow(/temperature/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, temperature: Number.NaN }),
    ).toThrow(/temperature/);
    expect(() =>
      createModelSessionSummarizer({ llm, model: 'm', chars: 10, promptVersion: '  ' }),
    ).toThrow(/promptVersion/);
  });

  it('requires a session id and a full isolation scope', async () => {
    const { llm } = fakeLlm('x');
    const producer = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    await expect(
      producer.summarize({ sessionId: ' ', turns: TURNS, isolation: ISOLATION }, signalOf()),
    ).rejects.toThrow(/sessionId/);
    await expect(
      producer.summarize(
        { sessionId: 's1', turns: TURNS, isolation: {} as IsolationContext },
        signalOf(),
      ),
    ).rejects.toThrow();
  });

  it('carries the prompt version and tokenizer identity a host pins', async () => {
    const { llm } = fakeLlm('summary');
    const producer = createModelSessionSummarizer({
      llm,
      model: 'm',
      chars: 100,
      promptVersion: 'custom-v2',
      temperature: 0.2,
      maxCompletionTokens: 300,
    });
    expect(producer.promptVersion).toBe('custom-v2');
    const other = createModelSessionSummarizer({ llm, model: 'other', chars: 100 });
    expect(other.promptDigest).not.toBe(producer.promptDigest);
    const summary = await producer.summarize(request(), signalOf());
    expect(summary.promptVersion).toBe('custom-v2');
    expect(summary.tokenizerId).toBeTruthy();
    expect(summary.tokenizerVersion).toBeTruthy();
  });

  it('composes with the lazy memo and the trace as a host writes it', async () => {
    const { llm, calls } = fakeLlm('A summary.');
    const producer = createModelSessionSummarizer({ llm, model: 'm', chars: 100 });
    const events: string[] = [];
    const trace = createLayerTrace({
      quota: { maxCalls: 1, maxChars: 10_000 },
      onEvent: (event) => events.push(`${event.layer}:${event.producer}:${event.outcome}`),
    });
    const lazy = createLazySessionSummaries({
      summarize: producer.summarize,
      promptVersion: producer.promptVersion,
      deadlineMs: 5_000,
      trace,
    });
    const first = await lazy.summaryOf(request());
    const second = await lazy.summaryOf(request());
    expect(first).toBe(second);
    expect(calls).toHaveLength(1);
    expect(events).toEqual(['l2:summary:ok']);

    // A second session is refused by the call quota before the producer is reached.
    await expect(lazy.summaryOf({ ...request(), sessionId: 's2' })).rejects.toMatchObject({
      kind: 'budget',
      retryable: false,
    });
    expect(events).toEqual(['l2:summary:ok']);
    expect(calls).toHaveLength(1);
    expect(trace.usage()).toEqual({
      calls: 1,
      chars: TURNS.reduce((total, turn) => total + turn.content.length, 0),
      costCny: 0,
    });
  });
});
