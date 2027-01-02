/**
 * The proactive replay: the pure cascade replayed over a script, and the two pages that render it.
 *
 * The checks pin the bookkeeping a raising performs — the spoken ledger entry and the loop moving
 * to `spoken` — so a later step sees the same state a stored session would see, and pin that the
 * rendered page escapes script text in the observation column.
 */
import { describe, expect, it } from 'vitest';

import { replayProactive } from '../proactive-replay.js';
import type { ProactiveReplayInput } from '../proactive-replay.js';
import { renderProactiveReplayFormPage, renderProactiveReplayPage } from '../portal.js';

describe('replayProactive', () => {
  it('speaks each overlapping loop once and counts the steps', () => {
    const input: ProactiveReplayInput = {
      sessionId: 'replay-1',
      loopTexts: ['send the expense report', 'book the flight'],
      observationTexts: ['the expense report is due friday', 'the flight is booked'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    };
    const replay = replayProactive(input);
    expect(replay.sessionId).toBe('replay-1');
    expect(replay.loops).toBe(2);
    expect(replay.steps).toHaveLength(2);
    expect(replay.steps[0]?.decision.status).toBe('speak');
    expect(replay.steps[0]?.decision.intentionId).toBe('loop-1');
    expect(replay.steps[1]?.decision.status).toBe('speak');
    expect(replay.steps[1]?.decision.intentionId).toBe('loop-2');
    expect(replay.spoken).toBe(2);
    expect(replay.silent).toBe(0);
    expect(replay.byReason['no-open-loop']).toBe(0);
  });

  it('reports low-confidence and low-overlap silences by reason', () => {
    const lowConfidence = replayProactive({
      sessionId: 'replay-2',
      loopTexts: ['send the expense report'],
      observationTexts: ['the expense report is due friday'],
      threshold: 0.95,
      overlapThreshold: 0.4,
    });
    expect(lowConfidence.steps[0]?.decision.reason).toBe('low-confidence');
    expect(lowConfidence.steps[0]?.decision.intentionId).toBe('loop-1');
    expect(lowConfidence.silent).toBe(1);
    expect(lowConfidence.byReason['low-confidence']).toBe(1);

    const lowOverlap = replayProactive({
      sessionId: 'replay-3',
      loopTexts: ['send the expense report'],
      observationTexts: ['the weather is mild today'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    });
    expect(lowOverlap.steps[0]?.decision.reason).toBe('low-overlap');
    expect(lowOverlap.byReason['low-overlap']).toBe(1);
  });

  it('answers no-open-loop without loops and keeps the echo after a raising', () => {
    const empty = replayProactive({
      sessionId: 'replay-4',
      loopTexts: [],
      observationTexts: ['anything at all'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    });
    expect(empty.steps[0]?.decision.reason).toBe('no-open-loop');
    expect(empty.steps[0]?.decision.intentionId).toBeNull();

    const echoed = replayProactive({
      sessionId: 'replay-5',
      loopTexts: ['send the expense report'],
      observationTexts: ['the expense report is due friday', 'the expense report is due friday'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    });
    expect(echoed.steps[0]?.decision.status).toBe('speak');
    expect(echoed.steps[1]?.decision.reason).toBe('no-open-loop');
    expect(echoed.steps[0]?.decision.observationDigest).toBe(
      echoed.steps[1]?.decision.observationDigest,
    );
  });

  it('refuses a session id that looks like an email address or a credential', () => {
    const base = {
      loopTexts: ['send the report'],
      observationTexts: ['send the report now'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    };
    expect(() => replayProactive({ ...base, sessionId: 'alice@example.com' })).toThrow(
      'must not look like an email address',
    );
    expect(() => replayProactive({ ...base, sessionId: 'ghp_abcdefghijklmnop' })).toThrow(
      'must not look like a credential or key',
    );
  });
});

describe('proactive replay pages', () => {
  it('renders a no-script form carrying the two example scripts', () => {
    const html = renderProactiveReplayFormPage();
    expect(html).toContain('action="/proactive"');
    expect(html).toContain('name="loops"');
    expect(html).toContain('name="observations"');
    expect(html).toContain('name="threshold"');
    expect(html).toContain('name="overlap"');
    expect(html).toContain('send the expense report');
    expect(html).not.toContain('<script');
  });

  it('renders steps, escape the observation text and list every silence count', () => {
    const replay = replayProactive({
      sessionId: 'replay-6',
      loopTexts: ['send the expense report'],
      observationTexts: ['<script>alert(1)</script> expense report', 'unrelated words here'],
      threshold: 0.5,
      overlapThreshold: 0.4,
    });
    const html = renderProactiveReplayPage(replay);
    expect(html).toContain('Proactive replay result');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('silent');
    expect(html).toContain('low-overlap');
    expect(html).toContain('—');
    expect(html).toContain('replay-6');
    expect(html).toContain('Replay another script');
  });
});
