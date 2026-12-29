/**
 * The SHACL validation summary as a closed component tree.
 *
 * Focus nodes, paths, values, shape ids and messages are source text that may contain markup
 * characters, so they never enter the tree: the tree carries formats, counts, the conformance
 * verdict and refusal reasons only; `renderValidationPage` in `portal.ts` prints every value with
 * `escapeHtml` outside the tree, the same split the shapes and reasoning pages use.
 */

import type { TreeNode } from './components.js';
import type { ValidationReading } from './validation.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The validation summary tree: an accepted reading shows the two syntaxes, the shape, result,
 * focus-node and unread-predicate counts, and a verdict badge; a refused reading shows one badge
 * per refusal.
 */
export function validationComponent(reading: ValidationReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const focusNodes = reading.focusCensus.reduce((sum, row) => sum + row.focus, 0);
    children.push(metric('shapes format', reading.shapesFormat));
    children.push(metric('data format', reading.dataFormat));
    children.push(metric('shapes', String(reading.shapeCount)));
    children.push(metric('results', String(reading.results.length)));
    children.push(metric('focus nodes', String(focusNodes)));
    children.push(metric('unread predicates', String(reading.ignored.length)));
    children.push(
      reading.conforms
        ? badge('conforms', 'product')
        : badge(`${String(reading.results.length)} result(s)`, 'gap'),
    );
    children.push(
      reading.ignored.length === 0
        ? badge('every shape predicate read', 'product')
        : badge(`${String(reading.ignored.length)} unread shape predicate(s)`, 'gap'),
    );
  } else {
    children.push(badge('refused', 'gap'));
    for (const refusal of reading.refusals) {
      children.push(badge(`refused: ${refusal.reason}`, 'gap'));
    }
  }
  return { kind: 'panel', props: { title: 'SHACL validation' }, children };
}
