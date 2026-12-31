/**
 * The consolidation schedule diagram: one column per step, the survivor curve over the initial
 * memory count, the forgotten cap and its label, the step cap, the caption and the empty-frame
 * scale guard.
 */
import { describe, expect, it } from 'vitest';

import { MAX_SCHEDULE_STEPS, consolidationScheduleDiagramOf } from '../index.js';
import type { ConsolidationScheduleReading, ConsolidationScheduleStepRow } from '../index.js';

const DAY = 86_400_000;
const NOW = 1_767_225_600_000;

type Accepted = Extract<ConsolidationScheduleReading, { readonly ok: true }>;

function step(overrides: Partial<ConsolidationScheduleStepRow> = {}): ConsolidationScheduleStepRow {
  return {
    now: NOW,
    accessCount: 0,
    applied: 0,
    skipped: 0,
    retained: 2,
    forgotten: 0,
    decayedEdges: 0,
    edges: [],
    memories: [],
    ...overrides,
  };
}

function reading(
  steps: readonly ConsolidationScheduleStepRow[],
  overrides: Partial<Accepted> = {},
): Accepted {
  return {
    ok: true,
    tenant: 'portal',
    fileName: 'schedule.json',
    forgettingThreshold: null,
    decay: true,
    memoryCount: 2,
    totalAccesses: 0,
    skippedAccesses: 0,
    survived: 2,
    everForgotten: 0,
    steps,
    survivors: ['alpha', 'beta'],
    ...overrides,
  };
}

function columns(svg: string): number {
  return svg.split('<g class="pg-svg-column">').length - 1;
}

describe('consolidationScheduleDiagramOf', () => {
  it('draws one column per step with its day label, cap and accessible title', () => {
    const view = consolidationScheduleDiagramOf(
      reading(
        [
          step({ now: NOW, retained: 1, forgotten: 1, accessCount: 1, applied: 1 }),
          step({ now: NOW + 2 * DAY, retained: 1, forgotten: 0, accessCount: 1, skipped: 1 }),
        ],
        { survived: 1, everForgotten: 1, totalAccesses: 2, skippedAccesses: 1 },
      ),
    );
    expect(view.drawn).toBe(2);
    expect(view.total).toBe(2);
    expect(view.truncated).toBe(0);
    expect(columns(view.svg)).toBe(2);
    expect(view.svg).toContain('pg-svg-verdict-bad');
    expect(view.svg).toContain(
      '2 memory(ies) · 2 step(s) · 1 survived · 1 forgotten · 2 access(es), 1 skipped',
    );
    expect(view.svg).toContain(
      'step 1: +0.0d, retained 1 of 2, forgotten 1, 1 applied / 0 skipped',
    );
    expect(view.svg).toContain(
      'step 2: +2.0d, retained 1 of 2, forgotten 0, 0 applied / 1 skipped',
    );
    expect(view.svg).toContain('text-anchor="middle">+2.0d');
    // Only the step that lost a memory carries the red cap label.
    expect(view.svg.split('>-1</text>').length - 1).toBe(1);
    expect(view.caption).toBe(
      'Memory consolidation schedule: 2 memory(ies), 2 step(s), 1 survived, 1 forgotten; 2 access(es), 1 skipped.',
    );
  });

  it('keeps the good verdict when every memory survived, with no cap label', () => {
    const view = consolidationScheduleDiagramOf(
      reading([step({ retained: 2, forgotten: 0 })], { survived: 2, everForgotten: 0 }),
    );
    expect(view.svg).toContain('pg-svg-verdict-good');
    expect(view.svg).not.toContain('pg-svg-violation');
    expect(view.svg).toContain('forgotten 0, 0 applied / 0 skipped');
  });

  it('caps the columns and states how many steps it omits', () => {
    const steps: ConsolidationScheduleStepRow[] = [];
    for (let index = 0; index < MAX_SCHEDULE_STEPS + 2; index += 1) {
      steps.push(step({ now: NOW + index * DAY, retained: 1, forgotten: index === 0 ? 1 : 0 }));
    }
    const view = consolidationScheduleDiagramOf(reading(steps, { survived: 1, everForgotten: 1 }));
    expect(view.drawn).toBe(MAX_SCHEDULE_STEPS);
    expect(view.total).toBe(MAX_SCHEDULE_STEPS + 2);
    expect(view.truncated).toBe(2);
    expect(columns(view.svg)).toBe(MAX_SCHEDULE_STEPS);
    expect(view.svg).toContain('showing the first 24 of 26 step(s)');
    expect(view.caption).toContain('The diagram shows the first 24 of 26 step(s).');
    expect(view.height).toBeGreaterThan(214);
  });

  it('draws empty tracks for a snapshot without memories', () => {
    const view = consolidationScheduleDiagramOf(
      reading([step({ retained: 0, forgotten: 0 })], {
        memoryCount: 0,
        survived: 0,
        everForgotten: 0,
        survivors: [],
      }),
    );
    expect(view.svg).not.toContain('NaN');
    expect(view.svg).toContain('0 memory(ies) · 1 step(s) · 0 survived · 0 forgotten');
    expect(columns(view.svg)).toBe(1);
    expect(view.svg).toContain('height="140"');
  });
});
