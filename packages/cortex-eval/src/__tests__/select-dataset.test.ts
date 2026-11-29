import { describe, expect, it, vi } from 'vitest';
import {
  DatasetKindError,
  datasetName,
  selectDatasetInstances,
} from '../datasets/select-dataset.js';
import type { LongMemEvalInstance } from '../datasets/longmemeval-loader.js';

const lmeRow: LongMemEvalInstance = {
  question_id: 'gpt4_1',
  question_type: 'multi-session',
  question: 'q',
  answer: 'a',
};

const locomoSample = {
  sample_id: 'sample-0',
  speaker_a: 'Caroline',
  conversation: {
    session_1: [{ speaker: 'Caroline', dia_id: 'D1:1', text: 'x' }],
    session_1_date_time: '2023/05/20 (Sat) 21:03',
  },
  qa: [
    { question: 'q1', answer: 'a1', evidence: ['D1:1'], category: 4 },
    { question: 'q2', answer: 'a2', evidence: ['D1:1'], category: 1 },
  ],
};

describe('datasetName', () => {
  it('names the report after the actual corpus, not a hardcoded LongMemEval', () => {
    // Run 46225363204 adapted a LoCoMo corpus into shared rows but the report
    // header said `dataset: longmemeval` beside a LoCoMo sha256. The name shown
    // to a reader must come from the same kind that selected the rows.
    expect(datasetName(undefined)).toBe('longmemeval');
    expect(datasetName('')).toBe('longmemeval');
    expect(datasetName('longmemeval')).toBe('longmemeval');
    expect(datasetName('locomo')).toBe('locomo');
  });

  it('refuses an unknown kind rather than labelling it LongMemEval', () => {
    expect(() => datasetName('locomoo')).toThrow(DatasetKindError);
  });
});

describe('selectDatasetInstances', () => {
  it('treats an unset or longmemeval kind as the archived identity path', () => {
    const parsed = [lmeRow];
    expect(selectDatasetInstances(undefined, parsed)).toEqual(parsed);
    expect(selectDatasetInstances('longmemeval', parsed)).toEqual(parsed);
  });

  it('refuses a non-array body before any loader runs', () => {
    expect(() => selectDatasetInstances(undefined, { nope: true })).toThrow(/JSON array/);
    expect(() => selectDatasetInstances('locomo', null)).toThrow(/JSON array/);
  });

  it('refuses an unknown dataset kind rather than defaulting to LongMemEval', () => {
    // A typo in CORTEX_DATASET must not silently benchmark the wrong corpus.
    expect(() => selectDatasetInstances('locomoo', [])).toThrow(DatasetKindError);
  });

  it('converts LoCoMo samples into shared-loader rows', () => {
    const rows = selectDatasetInstances('locomo', [locomoSample]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.question_type).toBe('locomo-cat4');
    expect(rows[0]!.corpus).toBe('sample-0');
    expect(rows[1]!.question_type).toBe('locomo-cat1');
  });

  it('applies a category filter to LoCoMo rows', () => {
    const rows = selectDatasetInstances('locomo', [locomoSample], { categories: [4] });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.question_type).toBe('locomo-cat4');
    expect(() => selectDatasetInstances('locomo', [locomoSample], { categories: [5] })).toThrow();
  });

  it('drops unselected categories before converting, so an unmapped one never throws', () => {
    // Run 46220957371 dispatched categories=4 but the corpus also carries cat3.
    // Filtering AFTER conversion still ran categoryToCapability on cat3 and
    // aborted before any question started. Filtering must happen first.
    const withCat3 = {
      ...locomoSample,
      qa: [
        ...locomoSample.qa,
        { question: 'counterfactual', answer: 'x', evidence: ['D1:1'], category: 3 },
      ],
    };
    const rows = selectDatasetInstances('locomo', [withCat3], { categories: [4] });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.question_type).toBe('locomo-cat4');
  });

  it('reports unresolvable gold ids instead of aborting the whole corpus', () => {
    // The published corpus has 9 unresolvable evidence ids (9/2815). A single
    // one used to abort before any question started (run 46222120944). The
    // question must survive, and the skipped ids must be printed, not hidden.
    const withOddEvidence = {
      ...locomoSample,
      qa: [{ question: 'odd', answer: 'a', evidence: ['D1:999'], category: 4 }, ...locomoSample.qa],
    };
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.map(String).join(' '));
    });
    try {
      const rows = selectDatasetInstances('locomo', [withOddEvidence]);
      expect(rows).toHaveLength(3);
      expect(rows[0]!.answer_session_ids).toEqual([]);
      expect(
        logs.some((line) => line.includes('unresolvable evidence id') && line.includes('D1:999')),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('caps LoCoMo rows with a limit', () => {
    const rows = selectDatasetInstances('locomo', [locomoSample], { limit: 1 });
    expect(rows).toHaveLength(1);
  });

  it('rejects a malformed LoCoMo sample with a named position', () => {
    expect(() =>
      selectDatasetInstances('locomo', [{ sample_id: 'bad', qa: [], conversation: {} }]),
    ).not.toThrow();
    expect(() => selectDatasetInstances('locomo', [null])).toThrow(/sample 0/);
  });
});
