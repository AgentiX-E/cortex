/**
 * The ontology reasoning summary as a closed component tree.
 *
 * Class ids, ancestor chains and property ids are model text written by a person and may contain
 * markup characters, so they never enter the tree: the catalogue refuses markup on strings, and a
 * reasoning page that refused to render a class named `a<b` would be a view that cannot show the
 * model it exists for. The tree carries counts and the cycle badge only; `renderReasoningPage` in
 * `portal.ts` prints the class, ancestor and property lists with `escapeHtml` outside the tree, the
 * same split the question and card pages use.
 */

import type { TreeNode } from './components.js';
import type { OntologyReasoning } from './reasoning.js';

/**
 * The reasoning summary tree: one panel with the class, property, closure-link and undeclared
 * counts and a badge that names the cycle state.
 */
export function reasoningComponent(reasoning: OntologyReasoning): TreeNode {
  const cyclic = reasoning.cyclic.length > 0;
  return {
    kind: 'panel',
    props: { title: 'Ontology reasoning' },
    children: [
      { kind: 'metric', props: { label: 'ontology', value: reasoning.id } },
      { kind: 'metric', props: { label: 'classes', value: String(reasoning.classes.length) } },
      {
        kind: 'metric',
        props: { label: 'properties', value: String(reasoning.properties.length) },
      },
      { kind: 'metric', props: { label: 'links', value: String(reasoning.links) } },
      {
        kind: 'metric',
        props: { label: 'undeclared', value: String(reasoning.undeclared.length) },
      },
      {
        kind: 'badge',
        props: { text: cyclic ? 'cyclic' : 'closed', tone: cyclic ? 'gap' : 'product' },
      },
    ],
  };
}
