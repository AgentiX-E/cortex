import { describe, expect, it } from 'vitest';
import {
  PROACTIVE_DECISION_SCHEMA,
  PROACTIVE_INTENTION_STATUSES,
  PROACTIVE_OBSERVATION_SCHEMA,
  PROACTIVE_OPEN_LOOP_SCHEMA,
  PROACTIVE_SILENCE_REASONS,
  PROACTIVE_TABLES,
  normalizeProactiveText,
  proactiveDigest,
  textDigest,
} from '../index.js';

describe('proactive types', () => {
  it('keeps the intention status set closed and exhaustive', () => {
    expect([...PROACTIVE_INTENTION_STATUSES]).toEqual([
      'open',
      'armed',
      'spoken',
      'dismissed',
      'resolved',
      'expired',
      'superseded',
    ]);
    expect(new Set(PROACTIVE_INTENTION_STATUSES).size).toBe(PROACTIVE_INTENTION_STATUSES.length);
    expect(Object.isFrozen(PROACTIVE_INTENTION_STATUSES)).toBe(true);
  });

  it('keeps the silence reason set closed in evaluation order', () => {
    expect([...PROACTIVE_SILENCE_REASONS]).toEqual([
      'switch-off',
      'no-open-loop',
      'expired',
      'not-due',
      'already-spoken',
      'low-overlap',
      'low-confidence',
    ]);
  });

  it('exposes distinct schema strings', () => {
    const schemas = [
      PROACTIVE_DECISION_SCHEMA,
      PROACTIVE_OPEN_LOOP_SCHEMA,
      PROACTIVE_OBSERVATION_SCHEMA,
    ];
    expect(new Set(schemas).size).toBe(3);
    expect(PROACTIVE_DECISION_SCHEMA).toBe('operon.proactive.decision/1');
  });

  it('names every profile table with its own prefix and freezes the map', () => {
    expect(PROACTIVE_TABLES).toEqual({
      openLoop: 'proactive.open_loop',
      observation: 'proactive.observation',
      spoken: 'proactive.spoken',
      sessionRegistry: 'session.registry',
      sessionSummary: 'session.summary',
      sessionTurn: 'session.turn',
      skillProvenance: 'skill.provenance',
    });
    expect(Object.isFrozen(PROACTIVE_TABLES)).toBe(true);
  });

  it('normalises whitespace and digests deterministically', () => {
    expect(normalizeProactiveText('  hello \n  world ')).toBe('hello world');
    expect(textDigest('hello  world')).toBe(textDigest('hello world'));
    expect(textDigest('hello world')).not.toBe(textDigest('Hello world'));
    expect(textDigest('hello world')).toMatch(/^[0-9a-f]{64}$/);
    expect(proactiveDigest(['a', 1])).toBe(proactiveDigest(['a', 1]));
    expect(proactiveDigest(['a', 1])).not.toBe(proactiveDigest(['a', 2]));
  });
});
