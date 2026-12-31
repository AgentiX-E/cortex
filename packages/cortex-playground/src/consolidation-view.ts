/**
 * The consolidation summary as a closed component tree.
 *
 * Memory ids are source text that may contain markup characters, so they never enter the tree:
 * the tree carries counts, the applied options and verdict badges only; `renderConsolidatePage`
 * in `portal.ts` prints every id, value and edge with `escapeHtml` outside the tree, the same
 * split the validation and inference pages use.
 */

import type { TreeNode } from './components.js';
import type { ConsolidationReading } from './consolidation.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The consolidation summary tree: an accepted reading shows the memory, retained, forgotten,
 * access, strengthened, edge and decayed-edge counts plus the applied threshold and decay verdict;
 * a refused reading shows one badge per refusal.
 */
export function consolidationComponent(reading: ConsolidationReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('memories in', String(reading.memoryCount)));
    children.push(metric('memories out', String(reading.retained)));
    children.push(metric('forgotten', String(reading.forgotten)));
    children.push(metric('accesses', String(reading.accessCount)));
    children.push(metric('strengthened', String(reading.strengthened)));
    children.push(metric('edges', String(reading.edges.length)));
    children.push(metric('edges removed by decay', String(reading.decayedEdges)));
    children.push(
      metric(
        'forgetting threshold',
        reading.forgettingThreshold === null
          ? 'kernel default'
          : String(reading.forgettingThreshold),
      ),
    );
    children.push(metric('edge decay', reading.decay ? 'on' : 'off'));
    children.push(
      reading.forgotten === 0
        ? badge('nothing forgotten', 'product')
        : badge(`${String(reading.forgotten)} forgotten`, 'gap'),
    );
  } else {
    children.push(badge('refused', 'gap'));
    for (const refusal of reading.refusals) {
      children.push(badge(`refused: ${refusal.reason}`, 'gap'));
    }
  }
  return { kind: 'panel', props: { title: 'Memory consolidation' }, children };
}
