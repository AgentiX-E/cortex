/**
 * The R2RML mapping summary as a closed component tree.
 *
 * Mapping ids, logical table names, templates, joins and lifted triples are source or data text
 * written outside the portal, so they never enter the tree: the tree carries the format id, counts,
 * fixed skip tones and refusal reasons only; `renderR2rmlPage` in `portal.ts` prints every value
 * with `escapeHtml` outside the tree, the same split the OKF and reasoning pages use.
 */

import type { TreeNode } from './components.js';
import type { R2rmlLift, R2rmlReading } from './r2rml.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The mapping summary tree: accepted readings show the format id, triple-map, predicate-object-map,
 * referencing-object, graph-map, SQL-query, other-chunk, triple and skipped-map counts, with
 * `no triple maps`, `sql query`, `no tables`, `lifted` and `lift refused` badges when they apply;
 * a refused reading shows the refusal badges alone.
 */
export function r2rmlComponent(reading: R2rmlReading, lift?: R2rmlLift): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const maps = reading.triplesMaps;
    const poms = maps.flatMap((map) => map.predicateObjectMaps);
    const referencing = poms.reduce(
      (total, pom) => total + pom.objects.filter((entry) => 'ref' in entry).length,
      0,
    );
    const graphMaps = maps.reduce(
      (total, map) =>
        total +
        map.graphs.length +
        map.predicateObjectMaps.reduce((inner, pom) => inner + pom.graphs.length, 0),
      0,
    );
    const sqlQueries = maps.filter((map) => map.logicalTable.kind === 'sqlQuery').length;
    children.push(metric('format', reading.formatId));
    children.push(metric('triple maps', String(maps.length)));
    children.push(metric('predicate-object maps', String(poms.length)));
    children.push(metric('referencing objects', String(referencing)));
    children.push(metric('graph maps', String(graphMaps)));
    children.push(metric('sql queries', String(sqlQueries)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (lift !== undefined) {
      children.push(metric('triples', lift.ok ? String(lift.triples.length) : '0'));
      children.push(metric('skipped maps', lift.ok ? String(lift.skipped.length) : '0'));
    }
    if (maps.length === 0) children.push(badge('no triple maps', 'gap'));
    if (sqlQueries > 0) children.push(badge('sql query', 'gap'));
    if (lift !== undefined) {
      if (!lift.ok) {
        children.push(badge('lift refused', 'gap'));
      } else {
        if (lift.skipped.some((entry) => entry.reason.startsWith('no table named'))) {
          children.push(badge('no tables', 'gap'));
        }
        if (lift.triples.length > 0) children.push(badge('lifted', 'product'));
      }
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'R2RML mapping' }, children };
}
