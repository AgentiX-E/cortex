/**
 * The consolidation workbench reading over real snapshots: what moves, what is forgotten, what
 * edges appear, and every named refusal the field-by-field validation can produce.
 */
import { describe, expect, it } from 'vitest';

import {
  consolidationOf,
  consolidationScheduleOf,
  isConsolidationSchedule,
  readConsolidation,
  readConsolidationSchedule,
} from '../index.js';

const DAY = 86_400_000;
const NOW = 1_767_225_600_000;

type MemoryInput = Record<string, unknown>;

function minimalMemory(id: string, overrides: MemoryInput = {}): MemoryInput {
  return { id, stability: 2, difficulty: 5, lastAccessedAt: NOW - 2 * DAY, ...overrides };
}

function snapshot(memories: readonly unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ now: NOW, memories, ...extra });
}

function reasonsOf(text: string): readonly string[] {
  const reading = consolidationOf('snapshot.json', text, 'tenant-a');
  if (reading.ok) throw new Error('expected the snapshot to be refused');
  return reading.refusals.map((refusal) => refusal.reason);
}

function detailsOf(text: string): readonly string[] {
  const reading = consolidationOf('snapshot.json', text, 'tenant-a');
  if (reading.ok) throw new Error('expected the snapshot to be refused');
  return reading.refusals.map((refusal) => refusal.detail);
}

describe('consolidate over an accepted snapshot', () => {
  it('strengthens a reviewed memory and records the edge after the decay pass', () => {
    const reading = consolidationOf(
      'store.json',
      snapshot([minimalMemory('alpha'), minimalMemory('beta')], {
        accesses: [{ memoryId: 'alpha', outcome: 'success', at: NOW, coactiveWith: ['beta'] }],
      }),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('tenant-a');
    expect(reading.now).toBe(NOW);
    expect(reading.forgettingThreshold).toBeNull();
    expect(reading.decay).toBe(true);
    expect(reading.memoryCount).toBe(2);
    expect(reading.retained).toBe(2);
    expect(reading.accessCount).toBe(1);
    expect(reading.strengthened).toBe(1);
    expect(reading.forgotten).toBe(0);
    expect(reading.decayedEdges).toBe(0);
    expect(reading.edges).toHaveLength(1);
    expect(reading.edges[0]?.a).toBe('alpha');
    expect(reading.edges[0]?.b).toBe('beta');
    expect(reading.edges[0]?.weight).toBeGreaterThan(0);
    expect(reading.edges[0]?.weight).toBeLessThan(0.1);
    const alpha = reading.memories.find((row) => row.id === 'alpha');
    const beta = reading.memories.find((row) => row.id === 'beta');
    expect(alpha?.forgotten).toBe(false);
    expect(alpha?.stabilityAfter).toBeGreaterThan(alpha?.stabilityBefore ?? 0);
    expect(alpha?.lastAccessedAfter).toBe(NOW);
    expect(alpha?.retrievabilityAfter).toBeGreaterThan(alpha?.retrievabilityBefore ?? 0);
    expect(beta?.stabilityAfter).toBe(beta?.stabilityBefore);
    expect(beta?.retrievabilityAfter).toBeCloseTo(beta?.retrievabilityBefore ?? 0, 12);
  });

  it('forgets an entry below the threshold and leaves its after values null', () => {
    const reading = consolidationOf(
      'store.json',
      snapshot([
        minimalMemory('stale', { stability: 1, lastAccessedAt: NOW - 10 * DAY }),
        minimalMemory('fresh', { lastAccessedAt: NOW }),
      ]),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.forgotten).toBe(1);
    expect(reading.retained).toBe(1);
    const stale = reading.memories.find((row) => row.id === 'stale');
    const fresh = reading.memories.find((row) => row.id === 'fresh');
    expect(stale?.forgotten).toBe(true);
    expect(stale?.stabilityAfter).toBeNull();
    expect(stale?.difficultyAfter).toBeNull();
    expect(stale?.lastAccessedAfter).toBeNull();
    expect(stale?.retrievabilityAfter).toBeNull();
    expect(fresh?.forgotten).toBe(false);
  });

  it('applies an explicit forgetting threshold and honours decay off', () => {
    const forgotten = consolidationOf(
      'store.json',
      snapshot(
        [
          minimalMemory('half', { stability: 1, lastAccessedAt: NOW - DAY / 2 }),
          minimalMemory('tap', { lastAccessedAt: NOW }),
        ],
        {
          forgettingThreshold: 0.7,
          decay: false,
          accesses: [{ memoryId: 'tap', outcome: 'success', at: NOW, coactiveWith: ['half'] }],
        },
      ),
      'tenant-a',
    );
    expect(forgotten.ok).toBe(true);
    if (!forgotten.ok) return;
    expect(forgotten.forgettingThreshold).toBe(0.7);
    expect(forgotten.decay).toBe(false);
    expect(forgotten.forgotten).toBe(1);
    expect(forgotten.edges).toHaveLength(1);
    expect(forgotten.edges[0]?.weight).toBeGreaterThan(0);

    const kept = consolidationOf(
      'store.json',
      snapshot(
        [
          minimalMemory('half', { stability: 1, lastAccessedAt: NOW - DAY / 2 }),
          minimalMemory('other', { stability: 1, lastAccessedAt: NOW }),
        ],
        {
          accesses: [{ memoryId: 'half', outcome: 'success', at: NOW, coactiveWith: ['other'] }],
        },
      ),
      'tenant-a',
    );
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.forgettingThreshold).toBeNull();
    expect(kept.forgotten).toBe(0);
    expect(kept.edges[0]?.weight).toBeGreaterThan(0);
    expect(kept.edges[0]?.weight).toBeLessThan(0.1);
  });

  it('reports a failure outcome as lower stability than the prior state', () => {
    const reading = consolidationOf(
      'store.json',
      snapshot([minimalMemory('tried')], {
        accesses: [{ memoryId: 'tried', outcome: 'failure', at: NOW }],
      }),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    const row = reading.memories[0];
    expect(row?.stabilityAfter).toBeLessThan(row?.stabilityBefore ?? 0);
    expect(reading.strengthened).toBe(1);
    expect(reading.edges).toHaveLength(0);
  });

  it('accepts the full optional memory shape and defaults the omitted fields', () => {
    const reading = consolidationOf(
      'store.json',
      snapshot([
        {
          id: 'full',
          content: 'a stored sentence',
          value: 0.9,
          confidence: 0.8,
          source: 'chat',
          sourceTrust: 0.7,
          type: 'semantic',
          tags: ['kept'],
          createdAt: NOW - 5 * DAY,
          lastAccessedAt: NOW - DAY,
          stability: 3,
          difficulty: 4,
          reads: 3,
        },
        minimalMemory('defaults'),
        minimalMemory('procedural', {
          type: 'procedural',
          content: '',
          value: 0,
          confidence: 0,
          sourceTrust: 1,
          tags: [],
        }),
      ]),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.memoryCount).toBe(3);
  });

  it('accepts an empty snapshot and a snapshot without accesses', () => {
    const empty = consolidationOf('empty.json', snapshot([]), 'tenant-a');
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.memoryCount).toBe(0);
    expect(empty.accessCount).toBe(0);
    expect(empty.edges).toHaveLength(0);
    expect(empty.memories).toHaveLength(0);

    const noAccesses = consolidationOf('store.json', snapshot([minimalMemory('only')]), 'tenant-a');
    expect(noAccesses.ok).toBe(true);
    if (!noAccesses.ok) return;
    expect(noAccesses.accessCount).toBe(0);
    expect(noAccesses.strengthened).toBe(0);
  });

  it('lists one edge per co-activated pair and skips self co-activation', () => {
    const reading = consolidationOf(
      'store.json',
      snapshot([minimalMemory('a'), minimalMemory('b')], {
        accesses: [
          { memoryId: 'a', outcome: 'success', at: NOW, coactiveWith: ['b', 'a'] },
          { memoryId: 'b', outcome: 'success', at: NOW, coactiveWith: ['a'] },
        ],
      }),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.edges).toHaveLength(1);
    expect(reading.edges[0]?.a).toBe('a');
    expect(reading.edges[0]?.b).toBe('b');
  });
});

describe('consolidation refusals', () => {
  it('refuses malformed JSON and non-object snapshots', () => {
    expect(reasonsOf('{not json')).toEqual(['malformed-json']);
    expect(reasonsOf('[]')).toEqual(['not-an-object']);
    expect(reasonsOf('null')).toEqual(['not-an-object']);
    expect(reasonsOf('"text"')).toEqual(['not-an-object']);
  });

  it('collects top-level structural refusals without running the batch', () => {
    expect(reasonsOf('{}')).toEqual(['invalid-now', 'invalid-memories']);
    expect(
      reasonsOf(
        JSON.stringify({
          now: 'soon',
          memories: [],
          forgettingThreshold: 2,
          decay: 'yes',
          accesses: {},
        }),
      ),
    ).toEqual(['invalid-now', 'invalid-forgetting-threshold', 'invalid-decay', 'invalid-accesses']);
    expect(
      reasonsOf(JSON.stringify({ now: NOW, memories: [], forgettingThreshold: -0.1 })),
    ).toEqual(['invalid-forgetting-threshold']);
  });

  it('refuses a memory entry that is not an object', () => {
    expect(reasonsOf(snapshot([null]))).toEqual(['invalid-memory']);
    expect(detailsOf(snapshot(['text']))[0]).toContain('memories[0] must be an object');
  });

  it('names every invalid memory field', () => {
    const cases: readonly (readonly [string, MemoryInput])[] = [
      ['id', minimalMemory('  ')],
      ['stability', minimalMemory('a', { stability: 0 })],
      ['stability', minimalMemory('a', { stability: '2' })],
      ['difficulty', minimalMemory('a', { difficulty: 0 })],
      ['difficulty', minimalMemory('a', { difficulty: 11 })],
      ['lastAccessedAt', minimalMemory('a', { lastAccessedAt: 'yesterday' })],
      ['content', minimalMemory('a', { content: 5 })],
      ['value', minimalMemory('a', { value: 2 })],
      ['confidence', minimalMemory('a', { confidence: -1 })],
      ['sourceTrust', minimalMemory('a', { sourceTrust: 'high' })],
      ['source', minimalMemory('a', { source: 1 })],
      ['type', minimalMemory('a', { type: 'other' })],
      ['tags', minimalMemory('a', { tags: 'x' })],
      ['tags', minimalMemory('a', { tags: ['ok', 2] })],
      ['createdAt', minimalMemory('a', { createdAt: null })],
      ['reads', minimalMemory('a', { reads: -1 })],
      ['reads', minimalMemory('a', { reads: 1.5 })],
    ];
    for (const [field, memory] of cases) {
      const reading = consolidationOf('snapshot.json', snapshot([memory]), 'tenant-a');
      expect(reading.ok).toBe(false);
      if (reading.ok) continue;
      expect(reading.refusals).toHaveLength(1);
      expect(reading.refusals[0]?.reason).toBe('invalid-memory-field');
      expect(reading.refusals[0]?.detail).toContain(`memories[0].${field} `);
    }
    const noId = consolidationOf(
      'snapshot.json',
      snapshot([{ stability: 2, difficulty: 5, lastAccessedAt: NOW }]),
      't',
    );
    expect(noId.ok).toBe(false);
    if (!noId.ok)
      expect(noId.refusals[0]?.detail).toContain('memories[0].id must be a non-blank string');
  });

  it('refuses a duplicate memory id and keeps reading the other entries', () => {
    const reading = consolidationOf(
      'snapshot.json',
      snapshot([minimalMemory('same'), minimalMemory('same')]),
      'tenant-a',
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals.map((refusal) => refusal.reason)).toEqual(['duplicate-memory-id']);
    expect(reading.refusals[0]?.detail).toContain('memories[1].id repeats "same"');
  });

  it('refuses a malformed access entry and an access naming an undeclared memory', () => {
    expect(
      reasonsOf(JSON.stringify({ now: NOW, memories: [minimalMemory('a')], accesses: [null] })),
    ).toEqual(['invalid-access']);
    expect(
      reasonsOf(
        JSON.stringify({
          now: NOW,
          memories: [minimalMemory('a')],
          accesses: [{ memoryId: '', outcome: 'maybe', at: 'then', coactiveWith: ['x', ''] }],
        }),
      ),
    ).toEqual([
      'invalid-access-field',
      'invalid-access-field',
      'invalid-access-field',
      'invalid-access-field',
    ]);
    expect(
      reasonsOf(
        JSON.stringify({
          now: NOW,
          memories: [minimalMemory('a')],
          accesses: [{ memoryId: 'missing', outcome: 'success', at: NOW }],
        }),
      ),
    ).toEqual(['unknown-memory']);
    expect(
      reasonsOf(
        JSON.stringify({
          now: NOW,
          memories: [minimalMemory('a')],
          accesses: [{ memoryId: 'a', outcome: 'success', at: NOW, coactiveWith: 'b' }],
        }),
      ),
    ).toEqual(['invalid-access-field']);
    expect(
      reasonsOf(
        JSON.stringify({
          now: NOW,
          memories: [minimalMemory('a')],
          accesses: [{ memoryId: 'a', outcome: 'success', at: NOW, coactiveWith: ['ghost'] }],
        }),
      ),
    ).toEqual(['unknown-coactive-memory']);
  });

  it('reports refusals for a memory batch before touching the accesses', () => {
    const reading = consolidationOf(
      'snapshot.json',
      snapshot([minimalMemory('a', { stability: -1 })], {
        accesses: [{ memoryId: 'ghost', outcome: 'success', at: NOW }],
      }),
      'tenant-a',
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals.map((refusal) => refusal.reason)).toEqual(['invalid-memory-field']);
  });
});

describe('readConsolidation over upload bytes', () => {
  it('decodes UTF-8 bytes and resolves the tenant', () => {
    const bytes = new TextEncoder().encode(snapshot([minimalMemory('alpha')]));
    const reading = readConsolidation('store.json', bytes);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).not.toBe('');
    expect(reading.fileName).toBe('store.json');
  });

  it('refuses a blank name and a non-byte payload', () => {
    expect(() => readConsolidation(' ', new Uint8Array())).toThrow(
      'readConsolidation needs a non-blank file name',
    );
    expect(() => readConsolidation('store.json', 'text' as unknown as Uint8Array)).toThrow(
      'readConsolidation needs the file bytes as a Uint8Array',
    );
  });
});

function scheduleOf(memories: readonly unknown[], steps: readonly unknown[]): string {
  return JSON.stringify({ memories, steps });
}

function scheduleReasons(memories: readonly unknown[], steps: unknown): readonly string[] {
  const reading = consolidationScheduleOf(
    'schedule.json',
    JSON.stringify({ memories, steps }),
    'tenant-a',
  );
  if (reading.ok) throw new Error('expected the schedule to be refused');
  return reading.refusals.map((refusal) => refusal.reason);
}

describe('consolidate over a schedule of steps', () => {
  it('evolves one store across steps and accounts skipped accesses', () => {
    const reading = consolidationScheduleOf(
      'schedule.json',
      scheduleOf(
        [
          minimalMemory('alpha'),
          minimalMemory('beta', { stability: 1, lastAccessedAt: NOW - 10 * DAY }),
        ],
        [
          {
            now: NOW,
            accesses: [{ memoryId: 'alpha', outcome: 'success', at: NOW, coactiveWith: ['beta'] }],
          },
          {
            now: NOW + 2 * DAY,
            accesses: [{ memoryId: 'beta', outcome: 'success', at: NOW + 2 * DAY }],
          },
        ],
      ),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('tenant-a');
    expect(reading.fileName).toBe('schedule.json');
    expect(reading.forgettingThreshold).toBeNull();
    expect(reading.decay).toBe(true);
    expect(reading.memoryCount).toBe(2);
    expect(reading.steps).toHaveLength(2);
    expect(reading.survived).toBe(1);
    expect(reading.everForgotten).toBe(1);
    expect(reading.totalAccesses).toBe(2);
    expect(reading.skippedAccesses).toBe(1);
    expect(reading.survivors).toEqual(['alpha']);

    const first = reading.steps[0];
    expect(first?.now).toBe(NOW);
    expect(first?.accessCount).toBe(1);
    expect(first?.applied).toBe(1);
    expect(first?.skipped).toBe(0);
    expect(first?.retained).toBe(1);
    expect(first?.forgotten).toBe(1);
    expect(first?.decayedEdges).toBe(0);
    expect(first?.edges).toHaveLength(1);
    expect(first?.edges[0]?.weight).toBeGreaterThan(0);
    expect(first?.memories.map((row) => row.id)).toEqual(['alpha', 'beta']);
    expect(first?.memories.find((row) => row.id === 'beta')?.forgotten).toBe(true);

    const second = reading.steps[1];
    expect(second?.now).toBe(NOW + 2 * DAY);
    expect(second?.accessCount).toBe(1);
    expect(second?.applied).toBe(0);
    expect(second?.skipped).toBe(1);
    expect(second?.retained).toBe(1);
    expect(second?.forgotten).toBe(0);
    expect(second?.edges).toEqual([]);
    // The plain values typed by the first step are the values read again at the second: the
    // store carries the kernel's own state from one step to the next.
    expect(second?.memories.map((row) => row.id)).toEqual(['alpha']);
    const alpha = second?.memories[0];
    expect(alpha?.forgotten).toBe(false);
    expect(alpha?.stabilityBefore).toBe(alpha?.stabilityAfter);
    expect(alpha?.stabilityBefore).toBe(
      first?.memories.find((row) => row.id === 'alpha')?.stabilityAfter,
    );
    expect(alpha?.retrievabilityAfter).toBeCloseTo(alpha?.retrievabilityBefore ?? 0, 12);
  });

  it('honours an explicit threshold and decay off across the steps', () => {
    const reading = consolidationScheduleOf(
      'schedule.json',
      JSON.stringify({
        memories: [
          minimalMemory('kept', { stability: 5, lastAccessedAt: NOW }),
          minimalMemory('gone', { stability: 1, lastAccessedAt: NOW - DAY / 2 }),
        ],
        forgettingThreshold: 0.7,
        decay: false,
        steps: [{ now: NOW }],
      }),
      'tenant-a',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.forgettingThreshold).toBe(0.7);
    expect(reading.decay).toBe(false);
    expect(reading.steps).toHaveLength(1);
    expect(reading.steps[0]?.accessCount).toBe(0);
    expect(reading.steps[0]?.applied).toBe(0);
    expect(reading.steps[0]?.forgotten).toBe(1);
    expect(reading.survivors).toEqual(['kept']);
    expect(reading.totalAccesses).toBe(0);
    expect(reading.skippedAccesses).toBe(0);
  });

  it('refuses malformed documents and a schedule that is not an object', () => {
    const malformed = consolidationScheduleOf('schedule.json', '{oops', 'tenant-a');
    expect(malformed.ok).toBe(false);
    if (malformed.ok) return;
    expect(malformed.refusals[0]?.reason).toBe('malformed-json');

    const array = consolidationScheduleOf('schedule.json', '[]', 'tenant-a');
    expect(array.ok).toBe(false);
    if (array.ok) return;
    expect(array.refusals[0]?.reason).toBe('not-an-object');
    expect(array.refusals[0]?.detail).toBe('the schedule must be a JSON object');
  });

  it('refuses structural problems before reading memories or steps', () => {
    expect(scheduleReasons([minimalMemory('a')], [])).toEqual(['invalid-steps']);
    expect(scheduleReasons([minimalMemory('a')], 'one')).toEqual(['invalid-steps']);
    expect(
      scheduleReasons([minimalMemory('a', { stability: -1 })], [{ now: NOW }, { now: NOW - 1 }]),
    ).toEqual(['invalid-memory-field']);
    const noMemories = consolidationScheduleOf(
      'schedule.json',
      JSON.stringify({ steps: [{ now: NOW }], forgettingThreshold: 2, decay: 'yes' }),
      'tenant-a',
    );
    expect(noMemories.ok).toBe(false);
    if (noMemories.ok) return;
    expect(noMemories.refusals.map((refusal) => refusal.reason)).toEqual([
      'invalid-forgetting-threshold',
      'invalid-decay',
      'invalid-memories',
    ]);
  });

  it('names every malformed step and access at its own path', () => {
    const memories = [minimalMemory('a')];
    expect(scheduleReasons(memories, ['first'])).toEqual(['invalid-step']);
    expect(scheduleReasons(memories, [{ now: 'later' }])).toEqual(['invalid-step-time']);
    expect(scheduleReasons(memories, [{ now: NOW }, { now: NOW - 1 }])).toEqual([
      'non-monotonic-step-time',
    ]);
    expect(scheduleReasons(memories, [{ now: NOW, accesses: 'one' }])).toEqual([
      'invalid-step-accesses',
    ]);
    const reading = consolidationScheduleOf(
      'schedule.json',
      scheduleOf(memories, [
        { now: NOW, accesses: [{ memoryId: 'ghost', outcome: 'success', at: NOW }] },
      ]),
      'tenant-a',
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals).toEqual([
      {
        reason: 'unknown-memory',
        detail: 'steps[0].accesses[0].memoryId "ghost" is not a declared memory',
      },
    ]);
    const detail = consolidationScheduleOf(
      'schedule.json',
      scheduleOf(memories, [{ now: NOW, accesses: ['first'] }]),
      'tenant-a',
    );
    expect(detail.ok).toBe(false);
    if (detail.ok) return;
    expect(detail.refusals[0]?.detail).toBe('steps[0].accesses[0] must be an object');
  });
});

describe('readConsolidationSchedule and isConsolidationSchedule', () => {
  it('decodes UTF-8 bytes, resolves the tenant and refuses bad arguments', () => {
    const bytes = new TextEncoder().encode(scheduleOf([minimalMemory('alpha')], [{ now: NOW }]));
    const reading = readConsolidationSchedule('schedule.json', bytes);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).not.toBe('');
    expect(reading.fileName).toBe('schedule.json');

    expect(() => readConsolidationSchedule(' ', new Uint8Array())).toThrow(
      'readConsolidationSchedule needs a non-blank file name',
    );
    expect(() =>
      readConsolidationSchedule('schedule.json', 'text' as unknown as Uint8Array),
    ).toThrow('readConsolidationSchedule needs the file bytes as a Uint8Array');
  });

  it('tells a schedule from a snapshot by the steps property alone', () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    expect(isConsolidationSchedule(encode(scheduleOf([], [{ now: NOW }])))).toBe(true);
    expect(isConsolidationSchedule(encode(JSON.stringify({ memories: [], steps: 'one' })))).toBe(
      true,
    );
    expect(isConsolidationSchedule(encode(snapshot([minimalMemory('alpha')])))).toBe(false);
    expect(isConsolidationSchedule(encode('[]'))).toBe(false);
    expect(isConsolidationSchedule(encode('{oops'))).toBe(false);
  });
});
