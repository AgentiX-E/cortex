/**
 * The consolidation summary tree and page: metric labels, verdict badges, the before/after rows,
 * the edge list and the refusal listing, with every source value escaped.
 */
import { describe, expect, it } from 'vitest';

import {
  consolidationComponent,
  consolidationOf,
  consolidationScheduleComponent,
  consolidationScheduleOf,
  renderConsolidatePage,
  renderConsolidateSchedulePage,
} from '../index.js';
import type { ConsolidationReading, ConsolidationScheduleReading } from '../index.js';
import type { TreeNode } from '../components.js';

const DAY = 86_400_000;
const NOW = 1_767_225_600_000;

function snapshot(memories: readonly unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ now: NOW, memories, ...extra });
}

function accepted(text: string): Extract<ConsolidationReading, { readonly ok: true }> {
  const reading = consolidationOf('store.json', text, 'tenant-a');
  if (!reading.ok) throw new Error('expected an accepted reading');
  return reading;
}

function labels(tree: TreeNode): readonly string[] {
  const children = tree.children ?? [];
  return children.map((child) => {
    const props = (child.props ?? {}) as Record<string, unknown>;
    if (child.kind === 'metric') return `${String(props['label'])}=${String(props['value'])}`;
    if (child.kind === 'badge') return `${String(props['tone'])}:${String(props['text'])}`;
    return child.kind;
  });
}

function memory(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, stability: 2, difficulty: 5, lastAccessedAt: NOW - 2 * DAY, ...extra };
}

describe('consolidationComponent', () => {
  it('summarises counts, the kernel default threshold and the clean verdict', () => {
    const reading = accepted(snapshot([memory('alpha')]));
    expect(labels(consolidationComponent(reading))).toEqual([
      'memories in=1',
      'memories out=1',
      'forgotten=0',
      'accesses=0',
      'strengthened=0',
      'edges=0',
      'edges removed by decay=0',
      'forgetting threshold=kernel default',
      'edge decay=on',
      'product:nothing forgotten',
    ]);
  });

  it('names an explicit threshold, decay off and a forgotten verdict', () => {
    const reading = accepted(
      snapshot([memory('stale', { stability: 1, lastAccessedAt: NOW - 10 * DAY })], {
        forgettingThreshold: 0.5,
        decay: false,
      }),
    );
    const rows = labels(consolidationComponent(reading));
    expect(rows).toContain('forgetting threshold=0.5');
    expect(rows).toContain('edge decay=off');
    expect(rows).toContain('gap:1 forgotten');
  });

  it('lists one refusal badge per reason for a refused reading', () => {
    const refused: ConsolidationReading = {
      ok: false,
      fileName: 'bad.json',
      refusals: [
        { reason: 'malformed-json', detail: 'x' },
        { reason: 'invalid-now', detail: 'y' },
      ],
    };
    expect(labels(consolidationComponent(refused))).toEqual([
      'gap:refused',
      'gap:refused: malformed-json',
      'gap:refused: invalid-now',
    ]);
  });
});

describe('renderConsolidatePage', () => {
  it('renders the diagram, the memory rows and the edge list with escaped values', () => {
    const html = renderConsolidatePage(
      accepted(
        snapshot([memory('alpha'), memory('<script>alert(1)</script>')], {
          accesses: [
            {
              memoryId: 'alpha',
              outcome: 'success',
              at: NOW,
              coactiveWith: ['<script>alert(1)</script>'],
            },
          ],
        }),
      ),
    );
    expect(html).toContain('<h1>Memory consolidation</h1>');
    expect(html).toContain('class="pg-svg"');
    expect(html).toContain('<h2>Memories</h2>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('<h2>Edges</h2>');
    expect(html).toContain('weight ');
  });

  it('states the empty memory and empty edge cases', () => {
    const html = renderConsolidatePage(accepted(snapshot([])));
    expect(html).toContain('The snapshot carries no memory.');
    expect(html).toContain('No co-activated pair was declared.');
  });

  it('renders a forgotten memory with dashes instead of after values', () => {
    const html = renderConsolidatePage(
      accepted(snapshot([memory('stale', { stability: 1, lastAccessedAt: NOW - 10 * DAY })])),
    );
    expect(html).toContain('→ — · forgotten');
  });

  it('renders the refusal list for a refused snapshot', () => {
    const html = renderConsolidatePage(consolidationOf('bad.json', '{oops', 'tenant-a'));
    expect(html).toContain('The snapshot was refused.');
    expect(html).toContain('malformed-json');
  });
});

function acceptedSchedule(
  text: string,
): Extract<ConsolidationScheduleReading, { readonly ok: true }> {
  const reading = consolidationScheduleOf('schedule.json', text, 'tenant-a');
  if (!reading.ok) throw new Error('expected an accepted schedule reading');
  return reading;
}

describe('consolidationScheduleComponent', () => {
  it('summarises the steps, survivors, skipped accesses and the all-retained verdict', () => {
    const reading = acceptedSchedule(
      JSON.stringify({
        memories: [memory('alpha', { stability: 5, lastAccessedAt: NOW })],
        steps: [{ now: NOW }],
      }),
    );
    expect(labels(consolidationScheduleComponent(reading))).toEqual([
      'steps=1',
      'memories in=1',
      'survived=1',
      'forgotten=0',
      'accesses=0',
      'accesses skipped=0',
      'edges removed by decay=0',
      'forgetting threshold=kernel default',
      'edge decay=on',
      'product:all retained',
    ]);
  });

  it('names an explicit threshold, decay off and a forgotten verdict', () => {
    const reading = acceptedSchedule(
      JSON.stringify({
        memories: [memory('stale', { stability: 1, lastAccessedAt: NOW - 10 * DAY })],
        forgettingThreshold: 0.5,
        decay: false,
        steps: [{ now: NOW }, { now: NOW + DAY, accesses: [] }],
      }),
    );
    const rows = labels(consolidationScheduleComponent(reading));
    expect(rows).toContain('steps=2');
    expect(rows).toContain('survived=0');
    expect(rows).toContain('forgetting threshold=0.5');
    expect(rows).toContain('edge decay=off');
    expect(rows).toContain('gap:1 forgotten');
  });

  it('lists one refusal badge per reason for a refused schedule', () => {
    const refused: ConsolidationScheduleReading = {
      ok: false,
      fileName: 'bad.json',
      refusals: [
        { reason: 'invalid-steps', detail: 'x' },
        { reason: 'non-monotonic-step-time', detail: 'y' },
      ],
    };
    expect(labels(consolidationScheduleComponent(refused))).toEqual([
      'gap:refused',
      'gap:refused: invalid-steps',
      'gap:refused: non-monotonic-step-time',
    ]);
  });
});

describe('renderConsolidateSchedulePage', () => {
  it('renders the curve, each step, its rows and edges, and the survivors escaped', () => {
    const html = renderConsolidateSchedulePage(
      acceptedSchedule(
        JSON.stringify({
          memories: [
            memory('alpha'),
            memory('<script>alert(1)</script>', { stability: 1, lastAccessedAt: NOW - 10 * DAY }),
          ],
          steps: [
            {
              now: NOW,
              accesses: [
                {
                  memoryId: 'alpha',
                  outcome: 'success',
                  at: NOW,
                  coactiveWith: ['<script>alert(1)</script>'],
                },
              ],
            },
            {
              now: NOW + 2 * DAY,
              accesses: [{ memoryId: 'alpha', outcome: 'success', at: NOW + 2 * DAY }],
            },
          ],
        }),
      ),
    );
    expect(html).toContain('<h1>Memory consolidation schedule</h1>');
    expect(html).toContain('<p class="pg-file">schedule.json</p>');
    expect(html).toContain('class="pg-svg"');
    expect(html).toContain('<h2>Steps</h2><ol class="pg-steps">');
    expect(html).toContain(
      '<p class="pg-step-meta">step 1 · +0.0d · retained 1 of 2 · forgotten 1 · accesses 1 (0 skipped) · edges removed by decay 0</p>',
    );
    expect(html).toContain(
      '<p class="pg-step-meta">step 2 · +2.0d · retained 1 of 2 · forgotten 0 · accesses 1 (0 skipped) · edges removed by decay 0</p>',
    );
    expect(html).toContain('<h2>Survivors</h2><ol class="pg-survivors">');
    expect(html).toContain('<li class="pg-survivor"><code>alpha</code></li>');
    expect(html).toContain('<span class="pg-edge-meta">weight ');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('states the empty survivor and empty edge cases', () => {
    const html = renderConsolidateSchedulePage(
      acceptedSchedule(
        JSON.stringify({
          memories: [memory('stale', { stability: 1, lastAccessedAt: NOW - 10 * DAY })],
          steps: [{ now: NOW }],
        }),
      ),
    );
    expect(html).toContain('No memory survived the schedule.');
    expect(html).not.toContain('<ol class="pg-edges">');

    const fine = renderConsolidateSchedulePage(
      acceptedSchedule(
        JSON.stringify({
          memories: [memory('alpha', { stability: 5, lastAccessedAt: NOW })],
          steps: [{ now: NOW }],
        }),
      ),
    );
    expect(fine).toContain('<li class="pg-survivor"><code>alpha</code></li>');
    expect(fine).not.toContain('<ol class="pg-edges">');
  });

  it('renders the refusal list for a refused schedule', () => {
    const html = renderConsolidateSchedulePage(
      consolidationScheduleOf('bad.json', JSON.stringify({ memories: [], steps: [] }), 'tenant-a'),
    );
    expect(html).toContain('The schedule was refused.');
    expect(html).toContain('invalid-steps');
    expect(html).not.toContain('<h2>Steps</h2>');
  });
});
