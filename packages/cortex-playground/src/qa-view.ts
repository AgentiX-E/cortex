/**
 * The question answer as a closed component tree.
 *
 * The question, the answer sentence and the passage ids are the person's own words or extracted
 * text and may contain markup characters, so they never enter the tree: the catalogue refuses
 * markup on strings and a portal that refused to show an answer because the question said "a < b"
 * would be a view that cannot show the question it exists for. The tree carries the counts and
 * the outcome badge only; `renderQaPage` in `portal.ts` prints the texts with `escapeHtml`
 * outside the tree, the same split the memory-card page uses.
 */

import type { QaAnswer } from './qa.js';
import type { TreeNode } from './components.js';

/**
 * The question summary tree: one panel with the term, hit and citation counts and whether an
 * answer was found.
 */
export function qaComponent(answer: QaAnswer): TreeNode {
  const answered = answer.answer !== null;
  return {
    kind: 'panel',
    props: { title: 'Knowledge question' },
    children: [
      { kind: 'metric', props: { label: 'terms', value: String(answer.terms.length) } },
      { kind: 'metric', props: { label: 'hits', value: String(answer.hits.length) } },
      { kind: 'metric', props: { label: 'citations', value: String(answer.citations.length) } },
      {
        kind: 'badge',
        props: { text: answered ? 'answered' : answer.outcome, tone: answered ? 'product' : 'gap' },
      },
    ],
  };
}
