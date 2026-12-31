/**
 * The consolidation summary tree and page: metric labels, verdict badges, the before/after rows,
 * the edge list and the refusal listing, with every source value escaped.
 */
import { describe, expect, it } from 'vitest';

import { consolidationComponent, consolidationOf, renderConsolidatePage } from '../index.js';
import type { ConsolidationReading } from '../index.js';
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
