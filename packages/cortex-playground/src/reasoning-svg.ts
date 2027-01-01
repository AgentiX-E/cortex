/**
 * The ontology class hierarchy as a server-rendered SVG indented tree.
 *
 * ## What the picture is
 *
 * The portal's `/reasoning` page prints, for every class, its transitive ancestor chain. A chain
 * is the closure, not the hierarchy: a reader asking "what sits directly under what, and where
 * does a definition put a class" has to compare ancestor lists by hand. The drawing places each
 * class under its direct parents the closure implies — an ancestor with no other declared
 * ancestor above it — one step of indent per hop, with an elbow connector from the parent, and
 * marks a contradicted class on the node. A class's rendered `definitions` stay on its tooltip.
 *
 * ## Why the cover, not the closure
 *
 * Drawing every ancestor pair would place one class at every level under each of its roots and
 * draw edges that repeat what a parent already says. The cover is the hierarchy the closure
 * implies: an ancestor `p` is a direct parent of `c` when `p` is an ancestor of `c` and no other
 * declared ancestor `q` of `c` has `p` as its own ancestor. A class with several direct parents is
 * placed once, under the first parent the traversal reaches, and every later parent edge to it is
 * counted as a skipped link rather than drawn twice.
 *
 * ## What it does not invent
 *
 * Ancestors naming a class the reading does not declare are counted and left off the picture: the
 * diagram has no node to put them on. An equivalent class is a sibling of the node, not its
 * parent, so the equivalence list stays on the text list below. A cycle has no root; its first
 * class in order starts a tree of its own, so its members are still placed.
 *
 * ## Determinism and caps
 *
 * Roots, siblings and rows are ordered by local name and then by id (code point order), so the
 * same reading always draws the same tree. At most {@link MAX_HIERARCHY_CLASSES} classes are
 * placed; what is past the cap is counted in `truncated` and stated in the caption and the
 * description. A diagram is never presented as the whole hierarchy when it is not.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

import type { OntologyReasoning, ReasoningClass } from './reasoning.js';
import { escapeHtml } from './components.js';
import { fitText, localName, numberText, svgDocument } from './svg.js';

/** The most classes one hierarchy draws; the rest is counted in `truncated`. */
export const MAX_HIERARCHY_CLASSES = 48;

const PAD = 10;
const INDENT = 18;
const ROW = 22;
const NODE_HEIGHT = 16;
const NODE_WIDTH = 200;
const LABEL_WIDTH = NODE_WIDTH - 10;

/** The projection of one reasoning reading into the hierarchy drawing. */
export type ReasoningDiagramView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly placed: number;
  readonly total: number;
  readonly truncated: number;
  readonly roots: number;
  readonly maxDepth: number;
  readonly skippedLinks: number;
  readonly undeclaredAncestors: number;
  readonly contradicted: number;
  readonly caption: string;
};

const compareClasses = (a: ReasoningClass, b: ReasoningClass): number => {
  const byLabel = codePointCompare(localName(a.id), localName(b.id));
  if (byLabel !== 0) return byLabel;
  return codePointCompare(a.id, b.id);
};

/**
 * Project one reasoning reading into an indented-tree SVG, or `undefined` when the reading
 * declares no class.
 */
export function reasoningDiagramOf(reasoning: OntologyReasoning): ReasoningDiagramView | undefined {
  if (reasoning.classes.length === 0) return undefined;

  const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
  const ancestorSets = new Map<string, Set<string>>();
  for (const entry of reasoning.classes) ancestorSets.set(entry.id, new Set(entry.ancestors));
  const children = new Map<string, string[]>();
  for (const entry of reasoning.classes) children.set(entry.id, []);
  const parented = new Set<string>();
  let skippedLinks = 0;
  let undeclaredAncestors = 0;

  for (const entry of reasoning.classes) {
    for (const parent of entry.ancestors) {
      if (!byId.has(parent)) {
        undeclaredAncestors += 1;
        continue;
      }
      let indirect = false;
      for (const between of entry.ancestors) {
        if (between === parent) continue;
        if (!byId.has(between)) continue;
        if ((ancestorSets.get(between) as Set<string>).has(parent)) {
          indirect = true;
          break;
        }
      }
      if (indirect) continue;
      parented.add(entry.id);
      (children.get(parent) as string[]).push(entry.id);
    }
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) =>
      compareClasses(byId.get(a) as ReasoningClass, byId.get(b) as ReasoningClass),
    );
  }

  const ordered = [...reasoning.classes].sort(compareClasses);
  const visited = new Set<string>();
  const rows: { entry: ReasoningClass; depth: number; parentRow: number | undefined }[] = [];
  let maxDepth = 0;
  let roots = 0;

  const visit = (id: string, depth: number, parentRow: number | undefined): void => {
    if (rows.length >= MAX_HIERARCHY_CLASSES) return;
    if (visited.has(id)) {
      skippedLinks += 1;
      return;
    }
    visited.add(id);
    const row = rows.length;
    rows.push({ entry: byId.get(id) as ReasoningClass, depth, parentRow });
    if (depth > maxDepth) maxDepth = depth;
    for (const child of children.get(id) as string[]) visit(child, depth + 1, row);
  };

  const start = (entry: ReasoningClass): void => {
    roots += 1;
    visit(entry.id, 0, undefined);
  };
  // A class with a direct parent in this reading is never a root, however early its label sorts.
  for (const entry of ordered) {
    if (rows.length >= MAX_HIERARCHY_CLASSES) break;
    if (visited.has(entry.id) || parented.has(entry.id)) continue;
    start(entry);
  }
  // Whatever is still unplaced has no root of its own — a subclass cycle: its first class in
  // order starts a tree so its members are still drawn.
  for (const entry of ordered) {
    if (rows.length >= MAX_HIERARCHY_CLASSES) break;
    if (visited.has(entry.id)) continue;
    start(entry);
  }

  const width = PAD * 2 + maxDepth * INDENT + NODE_WIDTH;
  const height = PAD * 2 + rows.length * ROW;
  const contradicted = new Set(reasoning.contradictions.map((item) => item.class));

  const edges: string[] = [];
  const nodes: string[] = [];
  let marked = 0;
  for (const [index, placed] of rows.entries()) {
    const x = PAD + placed.depth * INDENT;
    const y = PAD + index * ROW;
    if (placed.parentRow !== undefined) {
      const parent = rows[placed.parentRow] as (typeof rows)[number];
      const px = PAD + parent.depth * INDENT;
      const py = PAD + placed.parentRow * ROW;
      edges.push(
        `<path class="pg-svg-edge" d="M${numberText(px + 6)} ${numberText(py + NODE_HEIGHT)} ` +
          `V${numberText(y + NODE_HEIGHT / 2)} H${numberText(x)}"/>`,
      );
    }
    const definition = placed.entry.definitions ?? [];
    const title =
      definition.length === 0 ? placed.entry.id : `${placed.entry.id} — ${definition.join('; ')}`;
    const isContradicted = contradicted.has(placed.entry.id);
    if (isContradicted) marked += 1;
    const nodeClass = isContradicted ? 'pg-svg-node pg-svg-node-contradicted' : 'pg-svg-node';
    nodes.push(
      `<g class="${nodeClass}">` +
        `<title>${escapeHtml(title)}</title>` +
        `<rect x="${numberText(x)}" y="${numberText(y)}" width="${numberText(NODE_WIDTH)}" ` +
        `height="${numberText(NODE_HEIGHT)}" rx="3"/>` +
        `<text x="${numberText(x + 5)}" y="${numberText(y + 12)}">${escapeHtml(fitText(localName(placed.entry.id), LABEL_WIDTH))}</text>` +
        '</g>',
    );
  }

  const placed = rows.length;
  const total = reasoning.classes.length;
  const truncated = total - placed;
  const parts = [
    `Class hierarchy: ${String(placed)} of ${String(total)} class(es) placed in ${String(roots)} root(s), depth ${String(maxDepth)}.`,
  ];
  if (truncated > 0) {
    parts.push(
      `${String(truncated)} class(es) omitted (the diagram holds ${String(MAX_HIERARCHY_CLASSES)}).`,
    );
  }
  if (skippedLinks > 0) parts.push(`${String(skippedLinks)} parent link(s) not drawn.`);
  if (undeclaredAncestors > 0) {
    parts.push(`${String(undeclaredAncestors)} ancestor reference(s) outside this reading.`);
  }
  if (marked > 0) parts.push(`${String(marked)} contradicted class(es) marked.`);
  const caption = parts.join(' ');

  const svg = svgDocument({
    id: 'reasoning-hierarchy',
    title: 'Ontology class hierarchy',
    description: caption,
    width,
    height,
    body: edges.join('') + nodes.join(''),
  });
  return {
    svg,
    width,
    height,
    placed,
    total,
    truncated,
    roots,
    maxDepth,
    skippedLinks,
    undeclaredAncestors,
    contradicted: marked,
    caption,
  };
}
