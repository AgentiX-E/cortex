/**
 * The SKOS vocabulary summary as a closed component tree.
 *
 * IRIs, labels and definitions are source text written by a person and may contain markup
 * characters, so they never enter the tree: the tree carries counts, the format id and refusal
 * reasons only; `renderVocabularyPage` in `portal.ts` prints every name with `escapeHtml` outside
 * the tree, the same split the reasoning page uses.
 */

import type { TreeNode } from './components.js';
import type { VocabularyReading } from './vocabulary.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The vocabulary summary tree: accepted readings show the format id and the scheme, collection and
 * concept counts, a badge for deprecated concepts and one per decoder refusal; a refused reading
 * shows the refusal badges alone.
 */
export function vocabularyComponent(reading: VocabularyReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('schemes', String(reading.schemes.length)));
    children.push(metric('collections', String(reading.collections.length)));
    children.push(metric('concepts', String(reading.concepts.length)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    const deprecated = reading.concepts.filter((concept) => concept.deprecated).length;
    children.push(
      deprecated === 0
        ? badge('no deprecated concepts', 'product')
        : badge(`${String(deprecated)} deprecated concept(s)`, 'gap'),
    );
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'SKOS vocabulary' }, children };
}
