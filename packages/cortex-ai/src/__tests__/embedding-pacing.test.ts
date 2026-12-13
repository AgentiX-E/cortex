/**
 * The seam between the embedding adapter and its schedule.
 *
 * ## Why this is a test file of its own
 *
 * The gate's arithmetic is asserted in `pacing.test.ts` and the retry ladder's in `retry.test.ts`,
 * and both passed for as long as `OpenAIEmbedding` had no `pacer` option at all -- which is precisely
 * the defect: `44354315890` issued 3,129 embedding requests with no schedule in front of them and was
 * refused 431 times, while every test of the schedule was green. A seam that no test crosses is a
 * schedule that is tested and not installed, so what is asserted here is only the crossing: a slot is
 * claimed before each attempt leaves, and the answer is reported back after it lands.
 *
 * ## Why the fetch is injected rather than served
 *
 * The property is the ORDER of three events -- reserve, request, observe -- and a real socket would
 * put a scheduler and a port between them without adding anything to the assertion. The injected
 * `fetch` also lets the same test express a refusal followed by a success, which is the sequence the
 * schedule exists to learn from and the one a healthy provider never produces.
 */

import { describe, expect, it } from 'vitest';
import { OpenAIEmbedding } from '../embedding/openai.js';

type Event = string;

/** A fetch that answers from a script of statuses, recording when it was asked. */
function scriptedFetch(statuses: readonly number[], events: Event[]): typeof fetch {
  let index = 0;
  return (async () => {
    events.push(`request:${String(index)}`);
    const status = statuses[Math.min(index, statuses.length - 1)]!;
    index += 1;
    if (status !== 200) {
      return new Response(JSON.stringify({ error: { code: '1302' } }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ data: [{ embedding: [1, 2, 3] }] }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

/** A schedule that records what it was asked to do, ending the events list with its own name. */
function recordingPacer(events: Event[]): {
  reserve: () => number;
  observe: (status: number) => void;
} {
  return {
    reserve: () => {
      events.push('reserve');
      return 0;
    },
    observe: (status: number) => {
      events.push(`observe:${String(status)}`);
    },
  };
}

function embeddingWith(statuses: readonly number[], events: Event[]): OpenAIEmbedding {
  return new OpenAIEmbedding({
    baseUrl: 'https://example.invalid/v4',
    apiKey: 'test',
    model: 'embedding-3',
    dimensions: 3,
    fetchFn: scriptedFetch(statuses, events),
    pacer: recordingPacer(events),
    // Zero base delay so the retry is immediate: the assertion is about the order of events, and a
    // real backoff would put a second of wall clock inside `pnpm check` for no added evidence.
    retryBaseDelayMs: 0,
  });
}

describe('the embedding adapter consults its schedule', () => {
  it('claims a slot before the request and reports the status after it', async () => {
    const events: Event[] = [];
    await embeddingWith([200], events).embed(['a']);
    expect(events).toEqual(['reserve', 'request:0', 'observe:200']);
  });

  it('reports a refusal, so the schedule can widen, and the served retry so it can narrow', async () => {
    // The sequence the adaptive gate reads. A schedule told only about refusals could widen and
    // never narrow, and one bad minute would halve a run's throughput for the rest of it.
    const events: Event[] = [];
    await embeddingWith([429, 200], events).embed(['a']);
    expect(events).toEqual([
      'reserve',
      'request:0',
      'observe:429',
      'reserve',
      'request:1',
      'observe:200',
    ]);
  });

  it('works with a schedule that has nothing to learn, which is every fixed gate', async () => {
    // `observe` is optional precisely so a fixed gate need not implement an empty body; the adapter
    // must therefore not require it. A `pacer.observe(...)` without the optional call would throw
    // here and take every deployment with a configured rate down with it.
    const events: Event[] = [];
    const embedding = new OpenAIEmbedding({
      baseUrl: 'https://example.invalid/v4',
      apiKey: 'test',
      model: 'embedding-3',
      dimensions: 3,
      fetchFn: scriptedFetch([200], events),
      pacer: { reserve: () => 0 },
    });
    await expect(embedding.embed(['a'])).resolves.toHaveLength(1);
    expect(events).toEqual(['request:0']);
  });

  it('paces a request that was already refused once', async () => {
    // A retry is a request. A gate consulted only on the first attempt would police the absence of
    // traffic and not its rate, and the retry is exactly the request the provider just asked us to
    // delay.
    const events: Event[] = [];
    await embeddingWith([429, 429, 200], events).embed(['a']);
    expect(events.filter((e) => e === 'reserve')).toHaveLength(3);
  });
});
