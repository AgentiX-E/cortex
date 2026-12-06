/**
 * Strict TDD for the read-time/post-hoc score separation (issue #1, gap 3).
 *
 * The defect: `FeedbackEvent.score` was asked to be two incompatible things at
 * once. Platt calibration (`feedbackToCalibrationSamples`) and the TD error
 * (`feedbackDelta`) need the READ-TIME utility -- the prediction the machine
 * actually put in front of the reader, which is the same domain as the value
 * `decideRetrievalCalibrated` scores at decision time. Provenance
 * (`scoreProvenance`) needs the POST-HOC observation, which differs from the
 * read-time prior when a real external signal entered the chain.
 *
 * When `recordAdoption` wrote `adoption.score` (an answer-coverage ratio, only
 * known after the answer) into `score`, calibration fitted on coverage but
 * decided on read-time utility -- different axes, so the fitted boundary was
 * meaningless. The fix adds a separate `predictedScore` for the read-time
 * utility; `score` stays the post-hoc observation for provenance. Legacy hosts
 * that provide only `score` keep the historical behavior via fallback.
 *
 * RED first: `predictedScore` is not consumed yet.
 */
import { describe, expect, it } from 'vitest';
import type { FeedbackEvent } from '../feedback/ingest.js';
import { feedbackDelta } from '../credit/eligibility.js';

import {
  FeedbackLedger,
  feedbackToCalibrationSamples,
  scoreProvenance,
  type ReadEvent,
} from '../index.js';

const event = (over: Partial<FeedbackEvent> = {}): FeedbackEvent => ({
  id: 'f1',
  memoryId: 'm1',
  signal: 'helpful',
  score: 0.9, // post-hoc observation
  at: 200,
  ...over,
});

const read = (score: number): ReadEvent => ({ memoryId: 'm1', at: 100, score });

describe('RED: predictedScore separates the calibration axis from the post-hoc score', () => {
  it('fits calibration samples on predictedScore, not the post-hoc score', () => {
    // A host observed high post-hoc adoption (0.9) but the machine's read-time
    // utility was low (0.2). The calibrator must be fitted on 0.2, because that
    // is the value the decision path will actually feed it at answer time.
    const samples = feedbackToCalibrationSamples([
      event({ signal: 'helpful', score: 0.9, predictedScore: 0.2 }),
    ]);
    expect(samples).toEqual([{ score: 0.2, label: true }]);
  });

  it('falls back to score for legacy hosts that omit predictedScore', () => {
    const samples = feedbackToCalibrationSamples([event({ signal: 'misled', score: 0.4 })]);
    expect(samples).toEqual([{ score: 0.4, label: false }]);
  });

  it('computes the TD error against predictedScore, not the post-hoc score', () => {
    // observed=1 (helpful), baseline=predictedScore=0.2 -> delta=+0.8.
    // Using the post-hoc score 0.9 would give +0.1 and under-credit the item.
    expect(
      feedbackDelta(event({ signal: 'helpful', score: 0.9, predictedScore: 0.2 })),
    ).toBeCloseTo(0.8, 12);
    // misled: observed=0, baseline 0.2 -> -0.2 (not 0 - 0.9 = -0.9).
    expect(
      feedbackDelta(event({ signal: 'misled', score: 0.9, predictedScore: 0.2, id: 'f2' })),
    ).toBeCloseTo(-0.2, 12);
  });

  it('keeps neutral as zero surprise when predictedScore is present', () => {
    // neutral means observed==baseline, so delta is 0 regardless of the two
    // field values. The baseline MUST be predictedScore to keep this honest.
    expect(feedbackDelta(event({ signal: 'neutral', score: 0.9, predictedScore: 0.9 }))).toBe(0);
  });

  it('rejects a non-finite or out-of-range predictedScore at the ledger boundary', () => {
    const ledger = new FeedbackLedger();
    expect(ledger.tryAppend(event({ predictedScore: Number.NaN })).ok).toBe(false);
    expect(ledger.tryAppend(event({ predictedScore: 1.2 })).ok).toBe(false);
    expect(ledger.tryAppend(event({ predictedScore: -0.1 })).ok).toBe(false);
    expect(ledger.tryAppend(event({ predictedScore: 0.35 })).ok).toBe(true);
  });

  it('rejects a bad predictedScore in the barrel projection functions', () => {
    expect(() => feedbackToCalibrationSamples([event({ predictedScore: 2 })])).toThrow(
      /predictedScore/,
    );
    expect(() => feedbackDelta(event({ predictedScore: Number.NaN }))).toThrow(/predictedScore/);
  });

  it('leaves provenance on the post-hoc score, independent of predictedScore', () => {
    // Provenance asks "did the host observe something beyond the prior?" That
    // is the post-hoc score vs the read-time utility -- predictedScore must NOT
    // replace it, or a matching post-hoc score would be invisible.
    const p = scoreProvenance(
      [event({ signal: 'helpful', score: 0.9, predictedScore: 0.3 })],
      [read(0.3)],
    );
    expect(p.divergent).toBe(1);
    expect(p.source).toBe('host-observed');
    // Even when predictedScore exactly equals the read prior, a differing
    // post-hoc score still proves a real observation.
    const p2 = scoreProvenance(
      [event({ signal: 'misled', score: 0.8, predictedScore: 0.3, id: 'f2' })],
      [read(0.3)],
    );
    expect(p2.source).toBe('host-observed');
  });
});
