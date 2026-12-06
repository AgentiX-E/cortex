import { describe, expect, it } from 'vitest';
import {
  categoryToCapability,
  loadLoCoMo,
  LoCoMoCategoryError,
  sampleToInstances,
  type LoCoMoSample,
} from '../datasets/locomo-loader.js';
import { loadLongMemEval } from '../datasets/longmemeval-loader.js';

/** A representative LoCoMo sample: one dialogue, two speakers, two sessions, four qa rows. */
function sample(overrides: Partial<LoCoMoSample> = {}): LoCoMoSample {
  return {
    sample_id: 'sample-0',
    speaker_a: 'Caroline',
    speaker_b: 'Melanie',
    conversation: {
      session_1: [
        { speaker: 'Caroline', dia_id: 'D1:1', text: 'I started researching birds.' },
        { speaker: 'Melanie', dia_id: 'D1:2', text: 'What did you find?' },
      ],
      session_1_date_time: '2023/05/20 (Sat) 21:03',
      session_2: [
        { speaker: 'Caroline', dia_id: 'D1:3', text: 'The charity race raised 500 for birds.' },
      ],
      session_2_date_time: '2023/05/22 (Mon) 08:15',
    },
    qa: [
      {
        question: 'What did the charity race raise awareness for?',
        answer: 'birds',
        evidence: ['D1:3'],
        category: 4,
      },
      {
        question: 'What did Caroline research?',
        answer: 'birds',
        evidence: ['D1:1', 'D1:3'],
        category: 1,
      },
      {
        question: 'When did Melanie paint a sunrise?',
        answer: 'last summer',
        evidence: ['D1:2'],
        category: 2,
      },
    ],
    ...overrides,
  };
}

describe('categoryToCapability', () => {
  it('maps the published integer categories to cortex capabilities', () => {
    expect(categoryToCapability(1)).toBe('MR'); // multi-hop
    expect(categoryToCapability(2)).toBe('TR'); // temporal
    expect(categoryToCapability(4)).toBe('IE'); // single-hop
  });

  it('refuses a category it cannot map rather than defaulting to IE', () => {
    // A silent IE default would grade counterfactual/adversarial rows as extraction
    // and publish a number whose population was not the one asked for.
    expect(() => categoryToCapability(3)).toThrow(LoCoMoCategoryError);
    expect(() => categoryToCapability(5)).toThrow(LoCoMoCategoryError);
    expect(() => categoryToCapability(99)).toThrow(LoCoMoCategoryError);
  });
});

describe('sampleToInstances', () => {
  it('renders session turns into an ordered haystack with dates', () => {
    const instances = sampleToInstances(sample());
    expect(instances).toHaveLength(3);
    const first = instances[0]!;
    expect(first.haystack_sessions).toEqual([
      [
        { role: 'user', content: 'Caroline: I started researching birds.' },
        { role: 'assistant', content: 'Melanie: What did you find?' },
      ],
      [{ role: 'user', content: 'Caroline: The charity race raised 500 for birds.' }],
    ]);
    expect(first.haystack_dates).toEqual(['2023/05/20 (Sat) 21:03', '2023/05/22 (Mon) 08:15']);
  });

  it('gives every question of one dialogue the same corpus id', () => {
    const instances = sampleToInstances(sample());
    const corpora = new Set(instances.map((i) => i.corpus));
    expect(corpora.size).toBe(1);
    expect([...corpora][0]).toBe('sample-0');
  });

  it('maps category to capability through the question id prefix', () => {
    const instances = sampleToInstances(sample());
    // toCapability reads the id/type; the loader tags the raw type so the shared
    // LongMemEval mapper resolves it. cat4 -> IE, cat1 -> MR, cat2 -> TR.
    expect(instances[0]!.question_type).toBe('locomo-cat4');
    expect(instances[1]!.question_type).toBe('locomo-cat1');
    expect(instances[2]!.question_type).toBe('locomo-cat2');
  });

  it('anchors question_id to the original qa index across category filters', () => {
    // question_id is the pairing join key (paired-test.ts, sampling.ts). When
    // the id was built from the FILTERED ordinal, one question changed identity
    // depending on which categories the dispatch selected: a cat1 row was
    // `s#1` unfiltered but `s#0` under categories=[1]. Two runs with different
    // selections then failed to pair, and the two public entry points
    // disagreed on the identity of the same question. The id must be stable.
    const unfiltered = sampleToInstances(sample());
    const cat1Row = unfiltered.find((i) => i.question_type === 'locomo-cat1')!;
    const filtered = sampleToInstances(sample(), [1]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.question).toBe(cat1Row.question);
    expect(filtered[0]!.question_id).toBe(cat1Row.question_id);
  });

  it('keeps the gold answer text and marks evidence sessions', () => {
    const instances = sampleToInstances(sample());
    expect(instances[0]!.answer).toBe('birds');
    // D1:3 is in session 2, so the answer session id is that haystack index.
    expect(instances[0]!.answer_session_ids).toEqual(['2']);
  });

  it('keeps a question with an unresolvable evidence id but reports it, never silently', () => {
    // The published corpus has 9 unresolvable evidence ids out of 2,815 (9 of
    // them like "D", "D8:6; D9:17", "D:11:26"). Refusing the whole batch on the
    // first one aborted runs 46222120944/46220957371 before any question
    // started. The question is still answerable and gradeable; only its gold
    // annotation is incomplete, so keep it and report the id through the hook.
    const bad = sample({
      qa: [
        {
          question: 'unresolvable',
          answer: 'x',
          evidence: ['D1:999', 'D1:1'],
          category: 4,
        },
      ],
    });
    const unresolved: string[] = [];
    const rows = sampleToInstances(bad, undefined, (id) => unresolved.push(id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.question).toBe('unresolvable');
    // The resolvable id is kept; the unresolvable one is dropped from gold.
    expect(rows[0]!.answer_session_ids).toEqual(['1']);
    expect(unresolved).toEqual(['D1:999']);
  });

  it('keeps a question whose every evidence id is unresolvable', () => {
    // conv-42's favorite-movie question has evidence ["D"] -- nothing resolves.
    // It must still be answered and graded, with no gold turns attached.
    const bad = sample({
      qa: [{ question: 'movie', answer: 'x', evidence: ['D'], category: 4 }],
    });
    const rows = sampleToInstances(bad);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.answer_session_ids).toEqual([]);
  });

  /**
   * Two ids in one array element, which the corpus writes four times.
   *
   * `locomo-loader.ts` documents "9 unresolvable evidence ids out of 2,815" and names `"D8:6; D9:17"`
   * among them -- but both halves of that string are `dia_id`s that exist in the dialogue. The corpus
   * writes `['D8:6; D9:17']` and `['D9:1 D4:4 D4:6']`, one array element holding several ids, and a
   * loader that looks each element up whole resolves **none** of them: four questions lose their entire
   * gold annotation (13 ids), and one of those is LoCoMo cat-1's `conv-26#37`, which is why every
   * published cat-1 denominator is 281 rather than 282 and why that question can never be "delivered".
   *
   * Splitting is not a guess: the separator is in the data and each part is looked up in the same map
   * as every other id. A part that still does not resolve is reported exactly as before, by name.
   */
  it('splits several evidence ids written into one element instead of losing all of them', () => {
    const packed = sample({
      qa: [
        { question: 'semicolon', answer: 'birds', evidence: ['D1:1; D1:3'], category: 1 },
        { question: 'spaces', answer: 'birds', evidence: ['D1:1 D1:3'], category: 1 },
        // The same id twice, and an empty run between two separators: the split produces `''` and a
        // duplicate, and both have to leave the list as it was rather than reach the lookup as an
        // "unresolvable id" nobody wrote.
        { question: 'dupes', answer: 'birds', evidence: ['D1:1;;D1:1'], category: 1 },
      ],
    });
    const unresolved: string[] = [];
    const rows = sampleToInstances(packed, undefined, (id) => unresolved.push(id));
    expect(rows.map((row) => row.answer_session_ids)).toEqual([['1', '2'], ['1', '2'], ['1']]);
    // Nothing is reported, because nothing was lost: the id was a formatting artefact, not a hole.
    expect(unresolved).toEqual([]);
  });

  it('reports only the parts of a packed id that the corpus cannot resolve', () => {
    const mixed = sample({
      qa: [{ question: 'mixed', answer: 'birds', evidence: ['D1:1; D1:999'], category: 1 }],
    });
    const unresolved: string[] = [];
    const rows = sampleToInstances(mixed, undefined, (id) => unresolved.push(id));
    expect(rows[0]!.answer_session_ids).toEqual(['1']);
    // The hole is named as the corpus spells it, not as a prefix of it.
    expect(unresolved).toEqual(['D1:999']);
  });

  it('skips malformed turns and tolerates missing date/speaker annotations', () => {
    // A turn without a dia_id/text cannot be mapped to evidence; skipping it
    // keeps the session index stable. Missing date or speaker_a degrade to ''
    // rather than throwing, so a lightly annotated sample still converts.
    const base = sample({
      conversation: {
        session_1: [
          { speaker: 'Caroline', dia_id: 'D1:1', text: 'x' },
          { speaker: 'Caroline', dia_id: 'D1:2' } as never, // missing text -> skipped
          null as never,
        ],
      },
      qa: [{ question: 'q', answer: 'x', evidence: ['D1:1'], category: 4 }],
    });
    const { speaker_a: _speakerA, ...rough } = base; // absent speaker_a, not explicit undefined
    const instances = sampleToInstances(rough);
    expect(instances[0]!.haystack_sessions).toEqual([
      [{ role: 'assistant', content: 'Caroline: x' }],
    ]);
    expect(instances[0]!.haystack_dates).toEqual(['']);
  });

  it('does not confuse date-only session keys with session bodies', () => {
    const withDateOnly = sample({
      conversation: {
        session_1: [{ speaker: 'Caroline', dia_id: 'D1:1', text: 'x' }],
        session_1_date_time: '2023/05/20 (Sat) 21:03',
        session_2_date_time: '2023/05/21 (Sun) 21:03', // no body
      },
      qa: [{ question: 'q', answer: 'x', evidence: ['D1:1'], category: 4 }],
    });
    const instances = sampleToInstances(withDateOnly);
    expect(instances[0]!.haystack_sessions).toHaveLength(1);
    expect(instances[0]!.haystack_dates).toHaveLength(1);
  });
});

describe('loadLoCoMo', () => {
  it('attaches gold turns through the shared loader, not just an answer session id', () => {
    // Runs 46225363204/46234631581 graded LoCoMo with `answer_session_ids` set
    // but `haystack_session_ids` absent, so `goldTurnsOf` returned [] for every
    // question (verified on the real corpus: 0 of 841 cat4 rows had gold). The
    // adapter must emit both id arrays, aligned with haystack_sessions by index,
    // or the evidence-rendering arm silently measures an unannotated corpus.
    const instances = sampleToInstances(sample());
    expect(instances[0]!.haystack_session_ids).toEqual(['1', '2']);
    const dataset = loadLoCoMo([sample()]);
    const first = dataset.questions[0]!;
    expect(first.goldTurns).toEqual([
      '[2023/05/22 (Mon) 08:15] user: Caroline: The charity race raised 500 for birds.',
    ]);
    // The multi-hop row names two sessions; both must be in gold.
    const multiHop = dataset.questions[1]!;
    expect(multiHop.goldTurns).toHaveLength(3); // session 1 has 2 turns, session 2 has 1
  });

  it('produces a BenchmarkDataset that the shared runner can consume', () => {
    const dataset = loadLoCoMo([sample()]);
    expect(dataset.name).toBe('locomo');
    expect(dataset.questions).toHaveLength(3);
    expect(dataset.questions[0]!.capability).toBe('IE');
    expect(dataset.questions[0]!.corpus).toBe('sample-0');
    // It produces LongMemEvalInstance[] under the hood, so the shared loader's
    // rendering (turnText, goldTurns) applies unchanged.
    const viaShared = loadLongMemEval(sampleToInstances(sample()));
    expect(viaShared.questions[0]!.context).toEqual(dataset.questions[0]!.context);
  });

  it('respects a category filter and refuses an unsupported one', () => {
    const dataset = loadLoCoMo([sample()], { categories: [4] });
    expect(dataset.questions).toHaveLength(1);
    expect(dataset.questions[0]!.capability).toBe('IE');
    expect(() => loadLoCoMo([sample()], { categories: [5] })).toThrow(LoCoMoCategoryError);
  });

  it('filters an unmapped category before conversion instead of throwing (parity with selectDatasetInstances)', () => {
    // `selectDatasetInstances` passes categories into the converter so an
    // unselected cat3/5 never reaches categoryToCapability. `loadLoCoMo` used
    // to convert every qa first and filter the emitted rows afterwards, so the
    // same corpus aborted here but worked through the other public entry point.
    // Both entry points must agree: filter before conversion.
    const withCat3 = sample({
      qa: [
        { question: 'single hop', answer: 'birds', evidence: ['D1:3'], category: 4 },
        { question: 'counterfactual', answer: 'x', evidence: ['D1:1'], category: 3 },
      ],
    });
    const dataset = loadLoCoMo([withCat3], { categories: [4] });
    expect(dataset.questions).toHaveLength(1);
    expect(dataset.questions[0]!.capability).toBe('IE');
    expect(dataset.questions[0]!.question).toBe('single hop');
  });

  it('reports unresolvable gold ids through loadLoCoMo instead of dropping them silently', () => {
    // The converter's onUnresolved hook was threaded through selectDatasetInstances
    // but not loadLoCoMo, so the latter lost the same 9 bad ids with no log line.
    const withOddEvidence = sample({
      qa: [{ question: 'odd', answer: 'birds', evidence: ['D1:999'], category: 4 }],
    });
    const logs: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    try {
      loadLoCoMo([withOddEvidence]);
      expect(
        logs.some((line) => line.includes('unresolvable evidence id') && line.includes('D1:999')),
      ).toBe(true);
    } finally {
      console.log = original;
    }
  });

  it('caps questions at a limit without splitting a dialogue corpus', () => {
    const dataset = loadLoCoMo([sample()], { limit: 2 });
    expect(dataset.questions).toHaveLength(2);
    expect(new Set(dataset.questions.map((q) => q.corpus)).size).toBe(1);
  });

  it('refuses a non-finite or negative limit instead of publishing an empty score', () => {
    expect(() => loadLoCoMo([sample()], { limit: NaN })).toThrow(/non-negative finite/);
    expect(() => loadLoCoMo([sample()], { limit: -1 })).toThrow(/non-negative finite/);
  });
});
