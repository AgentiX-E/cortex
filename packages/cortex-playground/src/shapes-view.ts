/**
 * The SHACL shape summary as a closed component tree.
 *
 * Shape ids, parameter names and parameter values are source text and may contain markup
 * characters, so they never enter the tree: the tree carries the format id, counts and refusal
 * reasons only; `renderShapesPage` in `portal.ts` prints every name and value with `escapeHtml`
 * outside the tree.
 */

import type { TreeNode } from './components.js';
import type { ShapesReading } from './shapes.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The shape summary tree: accepted readings show the format id, the shape, node-shape,
 * property-shape, deactivated-shape and parameter counts plus refusal badges; a refused reading
 * shows the refusal badges alone.
 */
export function shapesComponent(reading: ShapesReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('shapes', String(reading.shapes.length)));
    const nodeShapes = reading.shapes.filter((shape) => shape.kind !== 'property').length;
    const propertyShapes = reading.shapes.filter((shape) => shape.kind !== 'node').length;
    const deactivated = reading.shapes.filter((shape) =>
      shape.parameters.some(
        (parameter) => parameter.name === 'deactivated' && parameter.values.includes('true'),
      ),
    ).length;
    const parameters = reading.shapes.reduce((total, shape) => total + shape.parameters.length, 0);
    children.push(metric('node shapes', String(nodeShapes)));
    children.push(metric('property shapes', String(propertyShapes)));
    children.push(metric('deactivated', String(deactivated)));
    children.push(metric('parameters', String(parameters)));
    children.push(metric('other chunks', String(reading.otherChunks)));
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'SHACL shapes' }, children };
}
