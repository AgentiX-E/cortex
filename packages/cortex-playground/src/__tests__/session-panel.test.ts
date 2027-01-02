/**
 * The session panel's pure layer: line parsing, named refusals and recomputed summaries.
 */
import { describe, expect, it } from 'vitest';

import { readSessionPanel } from '../index.js';
import type { SessionPanelResult } from '../index.js';

const TURNS = [
  'user | Please send the quarterly report by Friday.',
  'assistant | I will send the quarterly report.',
  'user | Remember to book the flight, not yet done.',
].join('\n');

function panel(result: SessionPanelResult) {
  if (!result.ok) throw new Error(`expected a panel, got: ${result.reason}`);
  return result.panel;
}

describe('readSessionPanel', () => {
  it('recomputes a deterministic summary and digest from the posted turns', () => {
    const first = panel(readSessionPanel({ sessionId: 's-1', turnsText: TURNS }));
    const second = panel(readSessionPanel({ sessionId: 's-1', turnsText: TURNS }));
    expect(first.summary.sessionId).toBe('s-1');
    expect(first.summary.turns).toBe(3);
    expect(first.summary.lastOrdinal).toBe(2);
    expect(first.summary.startedAt).toBe(0);
    expect(first.summary.updatedAt).toBe(2);
    expect(first.summary.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.summary.digest).toBe(second.summary.digest);
    expect(first.summary.text).toBe(second.summary.text);
    expect(first.summary.text).toContain('Please send the quarterly report by Friday.');
    expect(first.summary.text).toContain('not yet done.');
    expect(first.summary.text.length).toBeLessThanOrEqual(1200);
    expect(first.summary.openLoopIds).toEqual([]);
    expect(first.summary.skillIds).toEqual([]);
    expect(first.loops).toEqual([]);
    expect(first.evidence).toEqual([]);
    expect(first.degraded).toBe(false);
  });

  it('defaults a blank session id and refuses an email-shaped or credential-shaped one', () => {
    expect(panel(readSessionPanel({ sessionId: '   ', turnsText: TURNS })).sessionId).toBe(
      'session-1',
    );
    const email = readSessionPanel({ sessionId: 'alice@example.com', turnsText: TURNS });
    expect(email).toEqual({
      ok: false,
      reason: 'session id refused: session id must not look like an email address',
    });
    const key = readSessionPanel({ sessionId: 'sk-abcdef0123456789abcdef', turnsText: TURNS });
    expect(key.ok).toBe(false);
    if (!key.ok)
      expect(key.reason).toBe(
        'session id refused: session id must not look like a credential or key',
      );
  });

  it('refuses a missing transcript and malformed turn lines by 1-based line number', () => {
    expect(readSessionPanel({ sessionId: 's', turnsText: '' })).toEqual({
      ok: false,
      reason: 'the session panel needs at least one turn line',
    });
    expect(readSessionPanel({ sessionId: 's', turnsText: '\n   \n' })).toEqual({
      ok: false,
      reason: 'the session panel needs at least one turn line',
    });
    expect(readSessionPanel({ sessionId: 's', turnsText: 'user | ok\nno separator here' })).toEqual(
      {
        ok: false,
        reason: 'turn line 2 needs "role | text"',
      },
    );
    expect(readSessionPanel({ sessionId: 's', turnsText: 'user |\n' })).toEqual({
      ok: false,
      reason: 'turn line 1 needs "role | text"',
    });
    expect(readSessionPanel({ sessionId: 's', turnsText: ' | text' })).toEqual({
      ok: false,
      reason: 'turn line 1 needs "role | text"',
    });
    // Only the first bar splits: the text keeps any further bars.
    const panelWithBars = panel(
      readSessionPanel({ sessionId: 's', turnsText: 'user | a | b | c' }),
    );
    expect(panelWithBars.summary.turns).toBe(1);
  });

  it('parses open loops with ids, statuses and digests, naming unknown statuses', () => {
    const ok = panel(
      readSessionPanel({
        sessionId: 's-1',
        turnsText: TURNS,
        loopsText: 'open | send the report\n\narmed | book the flight\nspoken | pay the invoice',
      }),
    );
    expect(ok.loops.map((loop) => loop.id)).toEqual(['loop-1', 'loop-2', 'loop-3']);
    expect(ok.loops.map((loop) => loop.status)).toEqual(['open', 'armed', 'spoken']);
    expect(ok.loops.map((loop) => loop.text)).toEqual([
      'send the report',
      'book the flight',
      'pay the invoice',
    ]);
    for (const loop of ok.loops) {
      expect(loop.sessionId).toBe('s-1');
      expect(loop.targets).toEqual([]);
      expect(loop.createdAt).toBe(0);
      expect(loop.digest).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(ok.summary.openLoopIds).toEqual(['loop-1', 'loop-2', 'loop-3']);

    expect(
      readSessionPanel({ sessionId: 's', turnsText: TURNS, loopsText: 'open send the report' }),
    ).toEqual({ ok: false, reason: 'loop line 1 needs "status | text"' });
    expect(
      readSessionPanel({ sessionId: 's', turnsText: TURNS, loopsText: 'open | ok\nopen |' }),
    ).toEqual({ ok: false, reason: 'loop line 2 needs "status | text"' });
    expect(
      readSessionPanel({
        sessionId: 's',
        turnsText: TURNS,
        loopsText: 'open | ok\nsomeday | later',
      }),
    ).toEqual({
      ok: false,
      reason:
        'loop line 2 has unknown status "someday" (expected open, armed, spoken, dismissed, resolved, expired, superseded)',
    });
  });

  it('parses recalled evidence rows and refuses malformed rows by line', () => {
    const ok = panel(
      readSessionPanel({
        sessionId: 's-1',
        turnsText: TURNS,
        evidenceText: 's-1 | 2 | 0.82\n\ns-0 | 0 | 0.5\ns-2 | 5 | -0.25',
      }),
    );
    expect(ok.evidence).toEqual([
      { sessionId: 's-1', ordinal: 2, score: 0.82 },
      { sessionId: 's-0', ordinal: 0, score: 0.5 },
      { sessionId: 's-2', ordinal: 5, score: -0.25 },
    ]);

    expect(readSessionPanel({ sessionId: 's', turnsText: TURNS, evidenceText: 's-1 | 2' })).toEqual(
      { ok: false, reason: 'evidence line 1 needs "session id | ordinal | score"' },
    );
    expect(
      readSessionPanel({ sessionId: 's', turnsText: TURNS, evidenceText: 's-1 |  | 0.5' }),
    ).toEqual({ ok: false, reason: 'evidence line 1 needs "session id | ordinal | score"' });
    expect(
      readSessionPanel({ sessionId: 's', turnsText: TURNS, evidenceText: 's-1 | -1 | 0.5' }),
    ).toEqual({
      ok: false,
      reason: 'evidence line 1 ordinal must be a non-negative integer',
    });
    expect(
      readSessionPanel({ sessionId: 's', turnsText: TURNS, evidenceText: 's-1 | 1.5 | 0.5' }),
    ).toEqual({
      ok: false,
      reason: 'evidence line 1 ordinal must be a non-negative integer',
    });
    expect(
      readSessionPanel({
        sessionId: 's',
        turnsText: TURNS,
        evidenceText: 's-1 | 1 | 0.5\ns-2 | 0 | nan?',
      }),
    ).toEqual({ ok: false, reason: 'evidence line 2 score must be a finite number' });
  });

  it('carries the degraded flag and tolerates CRLF line endings', () => {
    const degraded = panel(
      readSessionPanel({
        sessionId: 's-1',
        turnsText: 'user | first\r\nassistant | second\r\n',
        loopsText: 'open | keep me\r\n',
        evidenceText: 's-1 | 1 | 0.7\r\n',
        degraded: true,
      }),
    );
    expect(degraded.degraded).toBe(true);
    expect(degraded.summary.turns).toBe(2);
    expect(degraded.loops).toHaveLength(1);
    expect(degraded.evidence).toHaveLength(1);
  });
});
