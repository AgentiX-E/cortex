/**
 * The RDF 1.2 workbench summary as a closed component tree.
 *
 * Format ids, version labels and counts are closed vocabulary; the term spellings and export
 * documents are source text, so they stay outside the tree and `renderRdf12Page` in `portal.ts`
 * prints them with `escapeHtml`.
 */
import type { TreeNode } from './components.js';
import type { Rdf12Accepted, Rdf12Reading, Rdf12Refused } from './rdf12.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

function refusedComponent(reading: Rdf12Refused): TreeNode {
  const children: TreeNode[] = [badge('refused', 'gap')];
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  return { kind: 'panel', props: { title: 'RDF 1.2 workbench' }, children };
}

function acceptedComponent(reading: Rdf12Accepted): TreeNode {
  const children: TreeNode[] = [
    metric('format', reading.formatId),
    metric('statements', String(reading.statements)),
    metric('triple terms', String(reading.tripleOccurrences)),
    metric('directional strings', String(reading.directionalOccurrences)),
    metric('required version', reading.version ?? '1.1'),
    metric('exports', String(reading.exports.length)),
    reading.version === undefined
      ? badge('RDF 1.1 graph', 'product')
      : badge(`needs ${reading.version}`, 'product'),
  ];
  for (const diff of reading.diffs) {
    children.push(
      metric(
        `differences ${diff.format}`,
        `${String(diff.onlyStandard.count)} / ${String(diff.onlyCanonical.count)}`,
      ),
    );
  }
  if (reading.tripleOccurrences > 0) children.push(badge('triple terms present', 'product'));
  if (reading.directionalOccurrences > 0) children.push(badge('directions present', 'product'));
  return { kind: 'panel', props: { title: 'RDF 1.2 workbench' }, children };
}

/** The workbench tree: counts, required version and presence badges, or the refusal badges. */
export function rdf12Component(reading: Rdf12Reading): TreeNode {
  return reading.ok ? acceptedComponent(reading) : refusedComponent(reading);
}
