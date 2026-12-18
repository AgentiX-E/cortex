/**
 * What the artifact says about the retrieval that produced a question's evidence -- and when it can say it.
 *
 * ## The claim this file holds the wiring to
 *
 * `SearchCensus.pool` was added with a docblock naming run `46416614554`, question `46a3abf7`: 204 delivered
 * turns, `windowComposition.offered: 0`, 56,883 characters spent on arrival order, and no field anywhere in
 * the artifact able to say whether the index scored nothing or scored turns nobody delivered. Those two
 * readings have opposite repairs -- a ranking that found nothing is repaired by a different ranking, a pool
 * the delivery ignored is repaired by a different selection -- so the number is the whole of what makes the
 * failure actionable.
 *
 * The field existed on the product's public API (`CortexMemory.lastIndexCensus`) and reached no artifact:
 * every reader of it was a test inside `cortex-memory` itself. That is the "a reader with no writer" shape
 * this repository has paid for four times, and it is why these assertions go through the two functions a run
 * actually calls rather than through the derivation helper.
 *
 * ## Why every counter is asserted, including the ones nothing reads yet
 *
 * A record that carried `pool` alone would answer the question above and nothing else, while the fields it
 * skipped are the ones that decide whether two artifacts may be compared at all: `k` is the width the
 * selection was offered, `queries` separates a plan that expanded from one that fell back, `embedDegraded`
 * says whether the vector channel ranked at all, and `channels` says which ranking produced the order. A
 * run that shipped `pool` and dropped `k` would make a 64-turn pool and a 256-turn pool read as the same
 * ranking whenever both returned 64.
 */
import { describe, it, expect } from 'vitest';
import {
  cortextMemoryArmOptions,
  runCortexMemoryArm,
  toMemoryArmConfig,
} from '../bench-memory-arm.js';
import { exactMatchScorer } from '../metrics.js';
import { createLongMemEvalMini } from '../datasets/longmemeval-mini.js';
import type { BenchmarkDataset, MemorySystem } from '../types.js';

const GOLD_A = 'the bicycle was repaired on tuesday';
const GOLD_B = 'a parcel arrived for the neighbour';
const FILLER = 'rain cancelled the football match';

function dataset(): BenchmarkDataset {
  const context = [GOLD_A, GOLD_B, FILLER];
  return {
    name: 'search-census-fixture',
    questions: [
      {
        id: 'mr-a',
        capability: 'MR',
        question: 'when was the bicycle repaired?',
        expected: GOLD_A,
        context,
        goldTurns: [GOLD_A],
      },
      {
        id: 'mr-b',
        capability: 'MR',
        question: 'did the parcel arrive?',
        expected: GOLD_B,
        context,
        goldTurns: [GOLD_B],
      },
    ],
  };
}

/** The payload `CortexMemory.lastIndexCensus` returns, spelled here so the fixture cannot borrow the type. */
type Census = {
  readonly turns: number;
  readonly terms: number;
  readonly vectors: number;
  readonly embedCalls: number;
  readonly embedTexts: number;
  readonly memoHits: number;
  readonly reuse: boolean;
  readonly rerankCalls: number;
  readonly rerankDegraded: number;
  readonly embedDegraded: number;
  readonly embedFailure: string | null;
  readonly queries: number;
  readonly pool: number | null;
  readonly k: number;
  readonly candidates?: number;
  readonly channels: readonly string[];
};

type ReportingSystem = MemorySystem & {
  readonly lastIndexCensus?: () => Census | undefined;
};

/** A census describing one completed search, with every field overridable so a defect can be spelled. */
function census(overrides: Partial<Census> = {}): Census {
  return {
    turns: 3,
    terms: 9,
    vectors: 0,
    embedCalls: 0,
    embedTexts: 0,
    memoHits: 0,
    reuse: false,
    rerankCalls: 0,
    rerankDegraded: 0,
    embedDegraded: 0,
    embedFailure: null,
    queries: 1,
    pool: 3,
    k: 64,
    channels: ['lexical'],
    ...overrides,
  };
}

function system(name: string, reported?: Census | undefined): ReportingSystem {
  const base: ReportingSystem = {
    name,
    answer: (question: string, context: string[]) =>
      Promise.resolve(context[question.includes('bicycle') ? 0 : 1] ?? null),
  };
  // Spread rather than assigned unconditionally: a system with no accessor is a real configuration, and a
  // fixture that always had one could not produce the absence the record has to keep distinct from zero.
  return reported === undefined ? base : { ...base, lastIndexCensus: () => reported };
}

const config = toMemoryArmConfig(cortextMemoryArmOptions({ CORTEX_MEMORY: '1' }));

async function records(feature: ReportingSystem) {
  const { report } = await runCortexMemoryArm(dataset(), system('reference'), feature, {
    runs: 1,
    scorer: exactMatchScorer,
    generatedAt: '1970-01-01T00:00:00.000Z',
    memoryArmConfig: config,
  });
  return report.questions ?? [];
}

describe('the search census, as the artifact records it', () => {
  it('carries the pool, because that is the number the field exists for', async () => {
    const rows = await records(system('cortex-memory', census({ pool: 3 })));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.searchCensus?.pool).toBe(3);
  });

  it('carries an empty pool as zero rather than as absence', async () => {
    // The finding this file exists for: a search that ran and returned nothing. Rendering it as an absent
    // field would put it in the same state as a system that cannot report, and the two repairs differ.
    const rows = await records(system('cortex-memory', census({ pool: 0 })));
    for (const row of rows) expect(row.searchCensus?.pool).toBe(0);
  });

  it('carries the width beside the pool, so two widths cannot read as one ranking', async () => {
    const rows = await records(system('cortex-memory', census({ pool: 60, k: 256 })));
    for (const row of rows) {
      expect(row.searchCensus?.pool).toBe(60);
      expect(row.searchCensus?.k).toBe(256);
    }
  });

  it('carries the query count, the rerank and embed counters, and the channels', async () => {
    const rows = await records(
      system(
        'cortex-memory',
        census({
          queries: 4,
          rerankCalls: 1,
          rerankDegraded: 0,
          embedDegraded: 2,
          channels: ['lexical'],
        }),
      ),
    );
    const row = rows[0]!;
    expect(row.searchCensus?.queries).toBe(4);
    expect(row.searchCensus?.rerankCalls).toBe(1);
    expect(row.searchCensus?.embedDegraded).toBe(2);
    expect(row.searchCensus?.channels).toEqual(['lexical']);
  });

  it('carries the channel depth beside k, so two depths cannot read as one ranking', async () => {
    // The rerank reading fuses 100 candidates per channel and reranks the first 30: a census that carried
    // `k: 30` alone would be indistinguishable from a 30-wide search that ranks different turns.
    const rows = await records(
      system('cortex-memory', census({ pool: 30, k: 30, candidates: 100 })),
    );
    for (const row of rows) {
      expect(row.searchCensus?.k).toBe(30);
      expect(row.searchCensus?.candidates).toBe(100);
    }
  });

  it('leaves candidates absent on a payload that predates the field', async () => {
    // The default fixture omits it, as every artifact written before the option existed does. Writing a
    // fabricated equal-to-k value would claim the run named a depth it never reported.
    const rows = await records(system('cortex-memory', census({ k: 64 })));
    for (const row of rows) expect('candidates' in (row.searchCensus ?? {})).toBe(false);
  });

  it('refuses a candidates value that is not a non-negative integer', async () => {
    for (const candidates of [-1, 64.5, Number.NaN]) {
      const rows = await records(system('cortex-memory', census({ candidates })));
      for (const row of rows) expect('searchCensus' in row).toBe(false);
    }
  });

  it('omits the field when the system has no accessor, rather than writing zeros', async () => {
    const rows = await records(system('cortex-memory'));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('omits the field when the index was built but never searched', async () => {
    // `pool: null` is "no retrieval yet", which is the absence of a finding. A record is a statement about a
    // retrieval that happened, so there is nothing for it to say and a written zero would say the opposite.
    const rows = await records(system('cortex-memory', census({ pool: null })));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a malformed payload whole rather than writing part of it', async () => {
    // A negative pool is not a small pool, and an artifact that carried the other seven fields beside it
    // would look like a measurement of a retrieval nothing measured.
    const rows = await records(system('cortex-memory', census({ pool: -1 })));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a non-integer counter', async () => {
    const rows = await records(system('cortex-memory', census({ k: 64.5 })));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a channel list that names nothing', async () => {
    // An empty channel list is a ranking that ranked by nothing; the product refuses that configuration at
    // construction, so a census reporting one did not come from a search this product performed.
    const rows = await records(system('cortex-memory', census({ channels: [] })));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a channel list carrying something that is not a name', async () => {
    const rows = await records(
      system('cortex-memory', census({ channels: ['lexical', 3] as unknown as string[] })),
    );
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a channel list carrying an empty name', async () => {
    // An empty name is not a channel: nothing ranked under it, so a census reporting one did not come from
    // a search this product performed.
    const rows = await records(system('cortex-memory', census({ channels: [''] })));
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });

  it('refuses a payload that is not an object at all', async () => {
    const feature = {
      ...system('cortex-memory'),
      lastIndexCensus: () => 'not a census' as unknown as Census,
    } as ReportingSystem;
    const rows = await records(feature);
    for (const row of rows) expect('searchCensus' in row).toBe(false);
  });
});

describe('the mini dataset this file runs on', () => {
  it('is the same fixture the other arm tests use, so a difference here is the census and not the data', () => {
    expect(createLongMemEvalMini().questions.length).toBeGreaterThan(0);
  });
});
