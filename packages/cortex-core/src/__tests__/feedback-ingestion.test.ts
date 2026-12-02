/**
 * Strict TDD for issue #1 gap 1: downstream feedback ingestion. RED first --
 * the module under test does not exist yet, so this file must fail to import.
 *
 * The defect class these tests exist to catch is a malformed post-hoc signal
 * being admitted into the store: a NaN weight or an out-of-range score would
 * turn a per-memory credit into NaN and poison every downstream value update,
 * and a duplicate delivery would silently overwrite the first verdict. Both
 * are "looks fine, corrupts silently" failures of the kind this repository
 * guards against at the boundary (§236.70-73).
 */
import { describe, it, expect } from 'vitest';
import {
  FeedbackLedger,
  feedbackToCalibrationSamples,
  aggregateCredit,
  fitFeedbackCalibrator,
  type FeedbackEvent,
  type FeedbackSignal,
} from '../feedback/ingest.js';

const event = (over: Partial<FeedbackEvent> = {}): FeedbackEvent => ({
  id: 'e1',
  memoryId: 'm1',
  signal: 'helpful',
  score: 0.8,
  weight: 1,
  at: 1000,
  ...over,
});

describe('RED: the feedback ingestion module exists and is strongly typed', () => {
  it('exports a ledger, a projection, an aggregation and a calibrator fit', () => {
    expect(typeof FeedbackLedger).toBe('function');
    expect(typeof feedbackToCalibrationSamples).toBe('function');
    expect(typeof aggregateCredit).toBe('function');
    expect(typeof fitFeedbackCalibrator).toBe('function');
  });
});

describe('FeedbackLedger.append validation (reject malformed signals at the door)', () => {
  const bad: Array<[string, Partial<FeedbackEvent>, RegExp]> = [
    ['empty id', { id: '' }, /id/],
    ['blank id', { id: '   ' }, /id/],
    ['empty memoryId', { memoryId: '' }, /memoryId/],
    ['blank memoryId', { memoryId: '  ' }, /memoryId/],
    ['unknown signal', { signal: 'maybe' as FeedbackSignal }, /signal/],
    ['NaN score', { score: Number.NaN }, /score/],
    ['Infinity score', { score: Number.POSITIVE_INFINITY }, /score/],
    ['score below 0', { score: -0.1 }, /score/],
    ['score above 1', { score: 1.1 }, /score/],
    ['NaN weight', { weight: Number.NaN }, /weight/],
    ['Infinity weight', { weight: Number.NEGATIVE_INFINITY }, /weight/],
    ['weight below 0', { weight: -0.01 }, /weight/],
    ['weight above 1', { weight: 1.01 }, /weight/],
    ['NaN timestamp', { at: Number.NaN }, /at/],
    ['Infinity timestamp', { at: Number.POSITIVE_INFINITY }, /at/],
    ['empty taskId', { taskId: '' }, /taskId/],
  ];

  for (const [name, over, pattern] of bad) {
    it(`rejects ${name}`, () => {
      const ledger = new FeedbackLedger();
      expect(() => ledger.append(event(over))).toThrow(pattern);
      expect(ledger.size).toBe(0);
    });
  }

  it('accepts a well-formed event and defaults an omitted weight to 1', () => {
    const ledger = new FeedbackLedger();
    const { weight: _omitted, ...withoutWeight } = event();
    const stored = ledger.append(withoutWeight);
    expect(stored.weight).toBe(1);
    expect(ledger.size).toBe(1);
  });

  it('accepts zero weight (a real "no evidence" verdict, not an invalid one)', () => {
    const ledger = new FeedbackLedger();
    expect(ledger.append(event({ weight: 0 })).weight).toBe(0);
  });

  it('freezes the stored record so a caller cannot rewrite an append-only verdict', () => {
    const ledger = new FeedbackLedger();
    const original = event();
    const stored = ledger.append(original);
    expect(Object.isFrozen(stored)).toBe(true);
    (original as { signal: FeedbackSignal }).signal = 'misled';
    expect(ledger.byId('e1')?.signal).toBe('helpful');
    try {
      (stored as { signal: FeedbackSignal }).signal = 'misled';
    } catch {
      // strict-mode assignment to a frozen object throws; either outcome is fine
    }
    expect(ledger.byId('e1')?.signal).toBe('helpful');
  });
});

describe('FeedbackLedger append-only semantics', () => {
  it('rejects a duplicate id instead of overwriting the first verdict', () => {
    const ledger = new FeedbackLedger();
    ledger.append(event({ signal: 'helpful' }));
    expect(() => ledger.append(event({ signal: 'misled' }))).toThrow(/duplicate/);
    expect(ledger.byId('e1')?.signal).toBe('helpful');
    expect(ledger.size).toBe(1);
  });

  it('tryAppend reports a duplicate without throwing and counts it', () => {
    const ledger = new FeedbackLedger();
    ledger.tryAppend(event());
    const result = ledger.tryAppend(event({ signal: 'misled' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('duplicate');
    expect(ledger.census().duplicates).toBe(1);
    expect(ledger.census().accepted).toBe(1);
  });

  it('tryAppend reports an invalid event without throwing and counts it', () => {
    const ledger = new FeedbackLedger();
    const result = ledger.tryAppend(event({ weight: Number.NaN }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('invalid');
    expect(ledger.census().invalid).toBe(1);
    expect(ledger.size).toBe(0);
  });

  it('returns defensive snapshots from byMemory and events', () => {
    const ledger = new FeedbackLedger();
    ledger.append(event());
    const list = ledger.byMemory('m1') as FeedbackEvent[];
    list.push(event({ id: 'fake' }));
    expect(ledger.byMemory('m1')).toHaveLength(1);
    const all = ledger.events() as FeedbackEvent[];
    all.length = 0;
    expect(ledger.size).toBe(1);
  });

  it('returns undefined for an unknown id and an empty list for an unknown memory', () => {
    const ledger = new FeedbackLedger();
    expect(ledger.byId('nope')).toBeUndefined();
    expect(ledger.byMemory('nope')).toEqual([]);
  });

  it('groups multiple events for the same memory and counts signals in the census', () => {
    const ledger = new FeedbackLedger();
    ledger.append(event({ id: 'a', signal: 'helpful' }));
    ledger.append(event({ id: 'b', signal: 'misled' }));
    ledger.append(event({ id: 'c', signal: 'neutral' }));
    expect(ledger.byMemory('m1')).toHaveLength(3);
    const census = ledger.census();
    expect(census.accepted).toBe(3);
    expect(census.helpful).toBe(1);
    expect(census.misled).toBe(1);
    expect(census.neutral).toBe(1);
  });
});

describe('credit and calibration projection (gap 1 -> gap 3)', () => {
  it('treats an omitted weight as 1 in credit aggregation', () => {
    const { weight: _omitted, ...withoutWeight } = event({ signal: 'helpful' });
    const credit = aggregateCredit([withoutWeight]);
    expect(credit.get('m1')).toBe(1);
  });

  it('aggregates a signed, weighted credit per memory and skips neutral', () => {
    const events: FeedbackEvent[] = [
      event({ id: 'a', memoryId: 'm1', signal: 'helpful', weight: 1 }),
      event({ id: 'b', memoryId: 'm1', signal: 'misled', weight: 0.5 }),
      event({ id: 'c', memoryId: 'm1', signal: 'neutral', weight: 1 }),
      event({ id: 'd', memoryId: 'm2', signal: 'helpful', weight: 0.25 }),
    ];
    const credit = aggregateCredit(events);
    expect(credit.get('m1')).toBeCloseTo(0.5, 12);
    expect(credit.get('m2')).toBeCloseTo(0.25, 12);
    expect(credit.has('m1')).toBe(true);
  });

  it('projects helpful/misled to labelled calibration samples and excludes neutral', () => {
    const events: FeedbackEvent[] = [
      event({ id: 'a', score: 0.9, signal: 'helpful' }),
      event({ id: 'b', score: 0.2, signal: 'misled' }),
      event({ id: 'c', score: 0.5, signal: 'neutral' }),
    ];
    const samples = feedbackToCalibrationSamples(events);
    expect(samples).toEqual([
      { score: 0.9, label: true },
      { score: 0.2, label: false },
    ]);
  });

  it('fits an abstention calibrator directly from feedback labels', () => {
    const events: FeedbackEvent[] = [
      event({ id: '1', score: 0.1, signal: 'misled' }),
      event({ id: '2', score: 0.2, signal: 'misled' }),
      event({ id: '3', score: 0.8, signal: 'helpful' }),
      event({ id: '4', score: 0.9, signal: 'helpful' }),
    ];
    const calibrator = fitFeedbackCalibrator(events);
    expect(calibrator(0.9)).toBeGreaterThan(calibrator(0.1));
  });

  it('rejects a feedback set with no usable labelled samples', () => {
    expect(() => fitFeedbackCalibrator([event({ signal: 'neutral' })])).toThrow(/non-empty/);
  });
});

describe('host-facing projections validate untrusted events (defence in depth)', () => {
  // The ledger validates at the door, but these are barrel-exported pure
  // functions that accept a public FeedbackEvent[] directly. A host can build
  // such an array from JSON/deserialisation, bypassing the ledger. TypeScript
  // cannot exclude NaN at runtime, and the module's own defect-class section
  // names "NaN weight -> NaN credit that sticks" as the failure to prevent.
  // gap 2's feedbackDelta already validates these fields; the projections must
  // agree rather than silently mis-crediting.
  it('aggregateCredit refuses a NaN weight instead of emitting NaN credit', () => {
    expect(() => aggregateCredit([event({ weight: Number.NaN })])).toThrow(/weight/);
  });

  it('aggregateCredit refuses an out-of-range weight', () => {
    expect(() => aggregateCredit([event({ weight: 1.5 })])).toThrow(/weight/);
  });

  it('aggregateCredit refuses an unknown signal instead of treating it as neutral', () => {
    expect(() => aggregateCredit([event({ signal: 'bogus' as never })])).toThrow(/signal/);
  });

  it('aggregateCredit refuses an out-of-range score', () => {
    expect(() => aggregateCredit([event({ score: 2 })])).toThrow(/score/);
  });

  it('feedbackToCalibrationSamples refuses a NaN score', () => {
    expect(() => feedbackToCalibrationSamples([event({ score: Number.NaN })])).toThrow(/score/);
  });

  it('feedbackToCalibrationSamples refuses an unknown signal', () => {
    expect(() => feedbackToCalibrationSamples([event({ signal: 'bogus' as never })])).toThrow(
      /signal/,
    );
  });
});
