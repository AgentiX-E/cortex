import { describe, expect, it } from 'vitest';
import { controlledGuardReplay } from '../portability-replay.js';

describe('controlledGuardReplay', () => {
  it('runs the real one-way guard through both downgrade steps', () => {
    const replay = controlledGuardReplay();
    expect(replay.initialBucket).toBe('as-measured');
    expect(replay.finalBucket).toBe('minimal');
    expect(replay.observations).toBe(80);
    expect(replay.signals.filter((signal) => signal !== null)).toHaveLength(12);
    expect(replay.downgrades).toEqual([
      {
        from: 'as-measured',
        to: 'guarded',
        signal: 'empty-completion',
        observed: 3,
        total: 3,
      },
      {
        from: 'guarded',
        to: 'minimal',
        signal: 'deadline-exceeded',
        observed: 3,
        total: 3,
      },
    ]);
  });

  it('starts from a caller-chosen bucket and stays one-way', () => {
    const guarded = controlledGuardReplay('guarded');
    expect(guarded.initialBucket).toBe('guarded');
    expect(guarded.finalBucket).toBe('minimal');
    expect(guarded.downgrades).toHaveLength(1);

    const minimal = controlledGuardReplay('minimal');
    expect(minimal.finalBucket).toBe('minimal');
    expect(minimal.downgrades).toEqual([]);
  });
});
